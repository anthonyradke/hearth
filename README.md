<p align="center">
  <img src="docs/icon.png" width="112" height="112" alt="Hearth icon">
</p>

<h1 align="center">Hearth</h1>

<p align="center">Status, history, alerts and service controls for a home server, in the browser or a native iOS app.</p>

<p align="center">
  <img src="https://img.shields.io/badge/iOS-Expo%20SDK%2057-000?logo=apple" alt="iOS, Expo SDK 57">
  <img src="https://img.shields.io/badge/Python-3.13-3776AB?logo=python&logoColor=white" alt="Python 3.13">
  <img src="https://img.shields.io/badge/FastAPI-SQLite-009688?logo=fastapi&logoColor=white" alt="FastAPI and SQLite">
</p>

Hearth monitors a Linux server and the services on it from a browser or an iPhone, plus any other machines that run its
small agent. It replaces SSHing in to run
`uptime`, `sensors` and `systemctl status` with one screen, and it sends an alert when something needs attention.
It was written for a laptop that hosts Minecraft and Valheim servers, Pi-hole and several self-hosted apps.

<p align="center">
  <img src="docs/screens.png" width="900" alt="Overview, Services, Games and Activity screens (demo data)">
</p>

There are two parts:

- `server/`, a FastAPI backend that runs on the server. Every 30 to 60 seconds it samples CPU, memory, disks,
  temperatures, network, battery, a configured list of systemd units, players on the game servers, Tailscale, Pi-hole
  and the state of the nightly backups. It keeps 48 hours of raw samples and 90 days of 5-minute averages in SQLite.
- `ios/`, the app (Expo / React Native). The backend serves its web build, which installs to a phone's Home Screen, and
  the same code builds as a native iOS app. Both talk to the backend over Tailscale.

A second machine runs the same package as an agent: no history, alerts or app of its own, just its collectors and
actions behind a token, polled by the main server over the tailnet.

## Features

- Overview answers "is everything fine?" in one line, then shows CPU, memory, disk, temperature, network and power
  tiles with sparklines, and the state of each game server.
- Services lists every configured unit by group, with memory, uptime, restarts and recent journal lines. Units the
  config allows can be started, stopped or restarted from the phone.
- Games shows who's online on each server, sends Minecraft console commands over RCON and edits Valheim's admin,
  permitted and banned lists.
- Activity is a feed of joins, leaves, service changes, alerts and every action taken from the app.
- Every chart can be scrubbed with a finger, across ranges from 1 hour to 90 days.
- Alerts go out through [ntfy](https://ntfy.sh), with grace periods, repeats and quiet hours.
- Other machines appear as their own sections, with the same controls, GPU load and SMART disk health.
- Devices lists every machine on the tailnet that the config names, including laptops and desktops with no agent: online
  or not, installed and newest versions of chosen tools, and buttons to update them, wake the machine or put it to sleep.

## Requirements

- A Linux server with systemd, Python 3.13, [uv](https://docs.astral.sh/uv/) and `lm-sensors`.
- Tailscale on the server and on every device that opens Hearth. It is published with Tailscale Serve.
- Node 22 to build the web app. Optional: a Mac with Xcode for the native iOS build.
- Optional: an [ntfy](https://ntfy.sh) topic for alerts and a [healthchecks.io](https://healthchecks.io) check.

## Install

```bash
(cd ios && npm ci && npm run build:web)   # the web app; skip it to install only the API
sudo ./install.sh            # first run creates /etc/hearth/config.toml from the example and stops
sudo nano /etc/hearth/config.toml
sudo ./install.sh            # installs to /opt/hearth, starts hearth.service, runs a self-test
sudo ./install.sh pair       # prints a one-time sign-in link for a browser
sudo cat /etc/hearth/token   # entered once in the native app
```

On an iPhone, open `https://<server>.<tailnet>.ts.net:8446` in Safari, use Share, then Add to Home Screen, and sign in
from there with a code. More codes come from Settings, then Add a device.

The Devices page is optional. Copy `server/fleet.example.toml` to `/etc/hearth/fleet.toml`, list the machines, and re-run
`install.sh`.

On a second machine, set `role = "agent"` and an `[agent]` section in its config, run the same `install.sh` there,
then add a `[[host]]` entry with that machine's token to the server's config and re-run `install.sh` on the server.

Everything machine-specific (units, game servers, RCON passwords, the Pi-hole app password, thresholds) lives in
`/etc/hearth/config.toml`; `server/config.example.toml` documents each setting. `install.sh` is safe to re-run after any
change; `sudo ./install.sh new-token` replaces the token and `new-readonly-token` the read-only one.

## How it works

```mermaid
flowchart LR
  phone["Browser or iOS app"] -- "HTTPS over the tailnet<br/>bearer token" --> serve["Tailscale Serve<br/>adds Tailscale-User-Login"]
  serve --> api["FastAPI<br/>(hearth user)"]
  api --> db[("SQLite<br/>48 h raw, 90 d averages")]
  sampler["Sampler<br/>every 30–60 s"] --> db
  sampler --> col["Collectors:<br/>/proc, sensors, systemd,<br/>RCON, Tailscale, Pi-hole,<br/>cellar status.json"]
  api -- "allowed units only" --> polkit["polkit rule → systemd"]
  polkit --> fleet["hearth-fleet jobs<br/>(the owner's user)"] -- SSH --> machines["Other machines"]
  rules["Alert rules"] --> ntfy["ntfy"]
  api -. "ping every minute" .-> hc["healthchecks.io"]
```

| Module | Role |
|---|---|
| `server/hearth/sampler.py` | Runs the collectors on a schedule and writes samples and rollups |
| `server/hearth/collectors/` | System, services, games, network and backup collectors |
| `server/hearth/rules.py`, `alerts.py` | Alert rules, grace periods, repeats, quiet hours and delivery |
| `server/hearth/actions.py`, `rcon.py` | Unit start/stop/restart, Minecraft RCON, Valheim list edits |
| `server/hearth/auth.py` | Bearer token plus the Tailscale identity check |
| `server/hearth/api.py` | The JSON API |
| `server/hearth/agent.py`, `remote.py` | The agent on another machine, and the server's client for it |
| `server/hearth/fleet.py`, `server/deploy/hearth-fleet` | The Devices page, and the job runner that checks and updates machines |
| `server/hearth/sessions.py`, `web.py` | Browser sign-in, and serving the web app |
| `ios/src/app` | Screens, one file per route (Expo Router) |
| `ios/src/lib` | API client, formatting, status logic and actions |

### Security

The API is reachable only on the tailnet, through Tailscale Serve, and is never exposed to the internet. Every request
needs a bearer token generated at install time, and the `Tailscale-User-Login` header that Serve adds has to match the
configured owner, so a stolen token alone isn't enough. Each browser trades a one-time code for a token of its own, which
Settings can revoke. A second, read-only token for local collectors opens only a short list of GET routes
(`docs/architecture.md`).

The backend runs as a dedicated `hearth` system user rather than an interactive account. It can read the journal and
nothing in home directories except the Valheim list files. The only units it can control are the ones the config
marks, through a generated polkit rule. It isn't in the `docker` group; container CPU and memory are read from cgroups.
Every action, including refused ones, is written to an audit log.

Updating or waking another machine needs the owner's SSH keys, which the backend never sees. It can only ask systemd to
start jobs that `install.sh` listed from `fleet.toml`; they run as the owner and take no input from the request.

### Alerts

Rules cover a unit that should be running and isn't, disk, memory, CPU and GPU temperature, SMART disk health,
running on battery, Tailscale key expiry, a failed or stale backup, Pi-hole not answering and a watched machine that
stops answering. Alerts about another machine carry its name as the title. A condition has to hold for a grace period before it's
sent: 90 seconds for critical, 5 minutes for warnings, so a quick restart never pages. Each alert is sent once,
repeated every 6 hours while still critical, and followed by a "Resolved" message. During quiet hours warnings wait
until morning and are dropped if they clear first; critical alerts always go out. Message text stays vague because
anyone with the ntfy topic can read it.

A server can't report its own failure, so Hearth also pings a [healthchecks.io](https://healthchecks.io) check every
minute and healthchecks.io alerts when the pings stop.

## API

JSON under `/api`. `/api/ping` is the only route that doesn't need auth; `/api/pair` needs the owner's login and a code
instead of a token.

- Reading: `overview`, `hosts`, `hosts/{id}`, `system`, `issues`, `services`, `services/{unit}` (with recent journal lines), `games`,
  `games/{id}`, `network`, `backups`, `history?key=cpu&range=24h` (1h, 6h, 24h, 7d, 30d, 90d), `events`, `alerts`,
  `audit`.
- Another machine's units are addressed as `<host>/<unit>`; its history keys are `<host>/cpu` and `mem:<host>/<unit>`.
- Devices: `GET fleet`, `POST fleet/check`, `POST fleet/{machine}/{action}`. Browser sign-in: `POST pair`, `POST pair/new`,
  `GET sessions`, `DELETE sessions/{id}`.
- Changing things: `POST services/{unit}/{start|stop|restart}` (only what the config allows for that unit),
  `POST games/{id}/rcon`, `GET/POST/DELETE games/{id}/lists/...` for Valheim's lists, and `POST alerts/test`.

## Build from source

```bash
cd server
uv sync
uv run pytest -q
HEARTH_CONFIG=/path/to/dev-config.toml uv run uvicorn --factory hearth.main:app --port 8010
```

The app, from `ios/`:

```bash
npm install
echo 'EXPO_PUBLIC_HEARTH_URL=https://<server>.<tailnet>.ts.net:8446' > .env.local   # not committed
npx expo start --port 8083
```

[docs/architecture.md](docs/architecture.md) covers the agent and how the server polls it.
[docs/development.md](docs/development.md) covers running the app on a phone and previewing layouts in a browser.
`ios/DESIGN.md` covers the design decisions.

## Known limitations

- One owner. Other machines are watched through the server, so when the server is down nothing reports them; each
  machine needs its own healthchecks.io-style heartbeat for that.
- Linux with systemd only; collectors read `/proc`, `/sys`, `lm-sensors` and the journal directly.
- Game support is Minecraft (via RCON) and Valheim (via its list files and logs).
- The native app signed with a free Apple ID expires after 7 days and has to be reinstalled from Xcode; the web app
  doesn't. Neither has push notifications, which is why alerts go through ntfy.

## License

MIT. See [LICENSE](LICENSE).
