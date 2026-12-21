"""The owner's machines for the Devices page: online or not, what they're doing, installed and newest versions, and a
fixed list of actions (wake, sleep, update a tool).

Hearth never runs any of it. /etc/hearth/fleet.toml lists the machines; deploy/hearth-fleet does the work as the owner
in hearth-fleet@<machine>.<action>.service and leaves JSON in status_dir. This module reads that JSON and asks systemd
to start one of those units, which polkit allows for the exact instances in the config and nothing else."""
from __future__ import annotations
import json, logging, os, re, time, tomllib
from typing import Annotated
from fastapi import APIRouter, Body, Depends, HTTPException, Request
from .actions import OpError, _run, systemctl
from .auth import check

log = logging.getLogger("hearth.fleet")
Who = Annotated[str, Depends(check)]
router = APIRouter(prefix="/api/fleet")
STATE_AGE = 60        # ask for a fresh state when the page is open and the last one is older than this
JOB_LOST = 25 * 60    # a job still "running" after this long died without saying so


class Fleet:
    def __init__(self, path: str, status_dir: str):
        self.status_dir = status_dir
        try:
            with open(path, "rb") as f:
                self.machines = tomllib.load(f).get("machine", [])
        except FileNotFoundError:
            self.machines = []
        except OSError as e:
            log.warning("no devices: %s", e)
            self.machines = []
        self.asked = 0.0

    def machine(self, mid: str) -> dict | None:
        return next((m for m in self.machines if m["id"] == mid), None)

    def read(self, name: str) -> dict:
        try:
            with open(os.path.join(self.status_dir, name)) as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def job(self, mid: str, action: str, now: float) -> dict | None:
        j = self.read(f"jobs/{mid}.{action}.json")
        if not j:
            return None
        if j.get("state") == "running" and now - (j.get("started") or 0) > JOB_LOST:
            j.update(state="failed", message="It stopped before it finished.")
        return {k: j.get(k) for k in ("state", "message", "started", "finished")}

    def start(self, instance: str) -> None:
        ok, detail = systemctl("start", f"hearth-fleet@{instance}.service", timeout=20, extra=("--no-block",))
        if not ok:
            raise OpError(502, detail or "systemd didn't start it")


def version_key(v: str) -> tuple:
    core, _, pre = v.partition("-")
    return tuple(int(x) if x.isdigit() else 0 for x in core.split(".")), not pre, \
        tuple((0, int(x)) if x.isdigit() else (1, x) for x in pre.split(".")) if pre else ()


def behind(latest: str | None, have: str | None) -> bool:
    return bool(latest and have and version_key(latest) > version_key(have))


def tag(t: dict) -> str | None:
    """Where a tool's newest version is looked up: a JSON file with "version" (latest_url), or an npm package's tag."""
    if t.get("latest_url"):
        return t["latest_url"]
    return f"{t['npm']}@{t.get('channel', 'latest')}" if t.get("npm") else None


MISSING = re.compile(r"not found|not recognized|no such file", re.I)


def view(fleet: Fleet, peers: dict[str, dict], now: float | None = None) -> dict:
    now = now or time.time()
    status = fleet.read("status.json")
    tags = status.get("latest") or {}
    out = []
    for m in fleet.machines:
        s = (status.get("machines") or {}).get(m["id"]) or {}
        peer = peers.get(m.get("peer", m["id"]))
        online = True if m.get("ssh") == "" else bool(peer and peer.get("online"))
        tools = []
        for t in m.get("tool", []):
            have = (s.get("tools") or {}).get(t["id"]) or {}
            new = tags.get(tag(t) or "")
            missing = not have.get("current") and bool(MISSING.search(have.get("error") or ""))
            tools.append({"id": t["id"], "name": t["name"], "icon": t.get("icon") or t["id"].split("-")[0],
                          "current": have.get("current"), "checked": have.get("checked"), "missing": missing,
                          "latest": new, "behind": behind(new, have.get("current")), "can_update": bool(t.get("update")),
                          "guard": bool(t.get("guard")), "note": t.get("note"),
                          "job": fleet.job(m["id"], f"update-{t['id']}", now)})
        state = s.get("state") if online else None
        out.append({"id": m["id"], "name": m.get("name", m["id"]), "kind": m.get("kind", "server"), "host": m.get("host"),
                    "online": online, "last_seen": (peer or {}).get("last_seen"),
                    "busy": s.get("busy") if online else None,
                    "mode": (state or {}).get("mode"), "state_ts": s.get("state_ts"),
                    "actions": [{"id": a, "label": v["label"], "confirm": v.get("confirm"), "when": v.get("when"),
                                 "job": fleet.job(m["id"], a, now)} for a, v in m.get("actions", {}).items()],
                    "tools": tools})
    return {"configured": bool(fleet.machines), "machines": out, "checked": status.get("versions_ts"),
            "latest_ok": status.get("latest_ok"),
            "updates": sum(t["behind"] for m in out for t in m["tools"])}


def _view(request: Request) -> dict:
    ts = request.app.state.sampler.state.tailscale or {}
    peers = {p["name"]: p for p in ts.get("peers") or []}
    if ts.get("self"):
        peers[ts["self"]["name"]] = {**ts["self"], "online": True}
    return view(request.app.state.fleet, peers)


@router.get("")
def fleet(request: Request, who: Who):
    f: Fleet = request.app.state.fleet
    now = time.time()
    # Someone is looking, so keep "busy" and "gaming" fresh. At most one request a minute reaches the machines.
    if f.machines and now - f.asked > STATE_AGE and now - (f.read("status.json").get("state_ts") or 0) > STATE_AGE:
        f.asked = now
        try:
            f.start("all.state")
        except OpError:
            pass  # the page still shows the last known state
    return _view(request)


@router.post("/check")
def check_now(request: Request, who: Who):
    _run(request, who, "check-updates", "devices", "", lambda: request.app.state.fleet.start("all.versions"))
    return {"ok": True}


@router.post("/{mid}/{action}")
def act(mid: str, action: str, request: Request, who: Who, force: bool = Body(False, embed=True)):
    f: Fleet = request.app.state.fleet
    m = f.machine(mid)
    if not m:
        raise HTTPException(404, "unknown machine")
    tool = next((t for t in m.get("tool", []) if action == f"update-{t['id']}" and t.get("update")), None)
    if not tool and action not in m.get("actions", {}):
        raise HTTPException(404, "that machine doesn't have that action")
    running = f.job(mid, action, time.time())
    if running and running["state"] == "running":
        raise HTTPException(409, "Already running")
    instance = f"{mid}.{action}" + (".force" if force and tool and tool.get("guard") else "")
    _run(request, who, action, mid, "stopping running threads" if instance.endswith(".force") else "",
         lambda: f.start(instance))
    return {"ok": True}
