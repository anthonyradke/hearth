# Architecture: watching other machines

The main server (`role = "server"`) is the only thing the app talks to. Other machines run the Hearth agent
(`role = "agent"`, `hearth-agent.service`), and the server polls each of them. This keeps one alert engine, one
history database, one token on the phone and one Tailscale Serve endpoint, and it lets the server notice when a machine
stops answering.

## The agent

`server/hearth/agent.py` reuses the server's collectors (system, services, games, and cellar's `status.json` when the
machine has cellar's state directory; otherwise `backups` is null) and the operations from `actions.py`
(start/stop/restart, Minecraft RCON, Valheim lists). It keeps no history and sends no alerts.

- `GET /agent/snapshot?since=<id>&instance=<id>` runs the collectors and returns the result, the samples to record, and
  player joins and leaves after event id `since`. Each agent run has a random `instance`; when the server asks with
  an old one, the agent sends every event it still holds, so neither side's restart loses or repeats an event.
- `GET /agent/journal/{unit}`, `POST /agent/units/{unit}/{verb}`, `POST /agent/games/{id}/rcon`,
  `GET/POST/DELETE /agent/games/{id}/lists/...` mirror the server's routes for that machine's own units and games.
- Every action is checked against the agent's own config, so the server can't make it do more than that config allows.
  RCON stays on the agent's localhost.

Auth is a bearer token (`/etc/hearth/token` on the agent, copied to the server's `[[host]] token_file`) and the
client's address, which has to be loopback or listed in `[agent] allow`. The unit listens on the address in
`[agent] listen` (normally the machine's tailnet address) and adds a cgroup firewall (`IPAddressDeny=any` plus the
allowed addresses), so nothing else on the LAN or the tailnet can reach it. It runs as the same unprivileged `hearth`
user as the server, with a polkit rule generated from its config. On a machine with an NVIDIA GPU, `install.sh` opens
`/dev/nvidiactl` and `/dev/nvidiaN` to the unit for `nvidia-smi`, and nothing else under `/dev`.

## The server's side

`server/hearth/remote.py` polls each `[[host]]` every 30 seconds, outside the sampler's lock so a machine that's down
can't hold up local collection or actions. Its data is renamed so it can't clash with the server's own:

| Thing | Server's own | On host `h` |
|---|---|---|
| Unit id in the API | `valheim.service` | `h/valheim.service` |
| Machine history keys | `cpu`, `disk:/data` | `h/cpu`, `h/disk:/data` |
| Unit history keys | `mem:valheim.service` | `mem:h/valheim.service` |
| Game ids, `players:<id>` | as configured | as configured on the agent (unique across machines) |
| Machine issue ids | `ram`, `disk:/` | `h:ram`, `h:disk:/` |
| Backup issue ids, target | `backup`, `backups` | `h:backup`, `backups:h` |

`/api/services`, `/api/games` and `/api/overview` merge every machine; each item carries `host`. `/api/backups` keeps
the server's own status at the top level and lists every machine that runs cellar under `hosts`
(`[{id, name, local, reachable, backups}]`); `/api/backups?host=h` returns one machine. Remote services also
carry `systemd_unit` (the plain name) and `section` (the group without the host prefix); their `group` is prefixed
with the host name so older apps that group by it keep the machines apart.

A host with no good poll for `unreachable_seconds` (90 by default) raises one critical issue, `<host>:unreachable`,
in place of all its other issues, which would be stale. Alerts store the host they're about and use its name as the
ntfy title.

## Disk health

SMART needs root, so `install.sh` writes `hearth-smart.service` and an hourly timer when the config lists devices
under `smart`. It runs `server/deploy/hearth-smart` as root with only `CAP_SYS_RAWIO`/`CAP_SYS_ADMIN` and read access
to those devices, saving `smartctl --json` output in `/var/lib/hearth-smart`. Hearth parses the files
(`collectors/smart.py`). A disk that's spun down isn't woken; its last file stays.

## Devices

The agent is for machines whose services matter. Devices (`fleet.toml`) is for every machine, including laptops and
desktops that sleep, and needs nothing installed on them: a Tailscale name says whether a machine is online, and SSH does
the rest.

The work needs the owner's SSH keys and tools, so it doesn't happen in the backend. `server/deploy/hearth-fleet` runs as the
owner in `hearth-fleet@<job>.service`, one unit per job:

- `all.versions` (hourly timer, and Check now) reads every tool's installed version and the newest one from npm's
  dist-tags. `all.state` counts running agent threads and runs each machine's `state` command; it is started at most once a
  minute, while the page is open.
- `<machine>.<action>` runs a command named in the config, such as wake or sleep.
- `<machine>.update-<tool>` runs the tool's own updater, then reads the version back. An updater that reports success but
  leaves the old version counts as failed. A tool marked `guard` is refused while threads are running on that machine, or
  when that can't be determined, unless the request is the `.force` job the app starts after asking.

`install.sh` writes the polkit rule from `hearth-fleet --units`, so the backend can start those exact instances and nothing
else. Requests carry no text that reaches a command. `fleet.toml` is handed to the job as a systemd credential, since
`/etc/hearth` is closed to other users. Results are JSON in `/var/lib/hearth-fleet`, which the backend only reads.

## The web app and browser sign-in

`npm run build:web` exports the app to static files and `install.sh` copies them to `/opt/hearth/web`. The backend serves
them from the same origin as the API, with a content security policy that allows only its own scripts and connections.

A signed-in device, or `sudo ./install.sh pair` on the server, creates an eight-character code that works once, for ten
minutes. A browser posts it to `/api/pair` with the owner's Tailscale login and gets a token of its own; the server keeps
only a SHA-256 hash. Eight wrong codes cancel every open code. The token lives in the browser's `localStorage` rather
than a cookie because cookies ignore the port, and other apps served from the same host name would receive it.

## The read-only token

The server accepts a second bearer token, `readonly_token_file` in the config (`/etc/hearth/token-readonly` by
default, root:hearth 640, created by `install.sh` and replaced with `sudo ./install.sh new-readonly-token`). It is for
local collectors that only need status. It has the same `Tailscale-User-Login` owner check as the full token, both
tokens are compared in constant time on every request, and a read-only token equal to the full one is ignored.

It opens only the routes in `READONLY_ROUTES` (`server/hearth/auth.py`), matched by method and route template, not the
raw URL: `GET /api/hosts`, `GET /api/hosts/{hid}`, `GET /api/services`, `GET /api/backups` and `GET /api/issues`. Each
of these reads the sampler's cached state and has no side effects. Every other route answers 403 to it: all actions,
RCON, list edits and the test alert, and the reads that carry secrets or personal data (journal lines, the ntfy topic
in `/api/alerts`, player names and IDs, tailnet peers and the public IP in `/api/network`). A new route is refused to
the read-only token until it is added to the list; `tests/test_auth.py` walks the whole route table to check that.
Agents don't have a read-only token.
