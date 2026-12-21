"""The Devices page (fleet.py) and the script that does the work (deploy/hearth-fleet)."""
import importlib.machinery, importlib.util, json, time
from pathlib import Path
import pytest
from fastapi.testclient import TestClient
from hearth import fleet as fl
from hearth.main import create_app

H = {"Authorization": "Bearer secret", "Tailscale-User-Login": "me@github"}
TOML = """
user = "me"
[[machine]]
id = "box"
ssh = ""
busy = "python3 -"
[[machine.tool]]
id = "t3"
name = "T3 Code"
npm = "t3"
version = "t3 --version"
update = "t3 update"
guard = true
settle = 0
[[machine.tool]]
id = "codex"
name = "Codex"
npm = "@a/codex"
version = "codex --version"
update = "codex update"
settle = 0
[[machine.tool]]
id = "agy"
name = "Antigravity"
icon = "antigravity"
latest_url = "https://example.test/linux_amd64.json"
version = "agy --version"
update = "agy update"
settle = 0
[[machine]]
id = "pc"
kind = "desktop"
[[machine.tool]]
id = "app"
name = "T3 app"
npm = "t3"
t3_url = "http://pc"
[machine.actions.wake]
label = "Wake"
run = "echo starting; echo awake"
when = "offline"
[machine.actions.bad]
label = "Bad"
run = "echo nope; exit 3"
"""


@pytest.fixture
def env(tmp_path, monkeypatch):
    (tmp_path / "fleet.toml").write_text(TOML)
    monkeypatch.setenv("HEARTH_FLEET_CONFIG", str(tmp_path / "fleet.toml"))
    monkeypatch.setenv("HEARTH_FLEET_DIR", str(tmp_path / "out"))
    path = str(Path(__file__).parent.parent / "deploy" / "hearth-fleet")
    spec = importlib.util.spec_from_loader("runner", importlib.machinery.SourceFileLoader("runner", path))
    r = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(r)
    r.out = tmp_path / "out"
    r.versions = {"t3": "1.0.0", "codex": "2.0.0", "agy": "1.6.0"}
    r.threads, r.ran = 0, []

    def on(m, command, timeout, stdin=None):
        if stdin == r.BUSY:
            return 0, f"busy {r.threads}" if r.threads is not None else "boom"
        r.ran.append(command)
        tool = command.split()[0]
        if command.endswith("--version"):
            return 0, f"{tool} v{r.versions[tool]} (x)"
        r.versions[tool] = r.after.get(tool, r.versions[tool])
        return 0, "done"
    r.after = {"t3": "1.1.0", "codex": "2.0.1", "agy": "1.6.1"}
    r.on = on
    r.latest = lambda cfg: {"t3@latest": "1.1.0", "@a/codex@latest": "2.0.1", "https://example.test/linux_amd64.json": "1.6.1"}
    r.endpoint = lambda m: None
    monkeypatch.setattr(r.time, "sleep", lambda s: None)
    return r


def job(r, name):
    return json.loads((r.out / "jobs" / f"{name}.json").read_text())


def test_units_are_exactly_the_config(env):
    assert env.instances(env.load()) == ["all.state", "all.versions", "box.update-t3", "box.update-t3.force",
                                         "box.update-codex", "box.update-agy", "pc.wake", "pc.bad"]


def test_versions_compare_like_semver(env):
    for m in (env.newer, fl.behind):
        assert m("2.1.353", "2.1.99") and m("0.1.17", "0.1.17-nightly.5") and m("1.0.0-nightly.10", "1.0.0-nightly.9")
        assert not m("1.0.0", "1.0.0") and not m("1.0.0-nightly.1", "1.0.0") and not m(None, "1.0.0") and not m("1.0.0", None)


def test_update_is_proved_by_the_version(env):
    env.do(env.load(), "box.update-codex")
    j = job(env, "box.update-codex")
    assert (j["state"], j["message"]) == ("ok", "Updated from 2.0.0 to 2.0.1")


def test_a_manifest_url_gives_the_newest_version(env):
    env.do(env.load(), "box.update-agy")
    assert job(env, "box.update-agy")["message"] == "Updated from 1.6.0 to 1.6.1"
    assert env.tag({"npm": "x", "latest_url": "https://u"}) == "https://u" == fl.tag({"npm": "x", "latest_url": "https://u"})
    assert env.tag({"npm": "@a/b", "channel": "next"}) == "@a/b@next" and env.tag({}) is None


def test_latest_reads_npm_tags_and_manifests(env, monkeypatch):
    cfg = env.load()
    pages = {"/-/package/t3/dist-tags": '{"latest": "1.2.0"}', "/-/package/@a%2fcodex/dist-tags": "not json",
             "https://example.test/linux_amd64.json": '{"version": "1.7.0", "url": "x"}'}
    monkeypatch.setattr(env, "run", lambda args, timeout: (0, next((v for k, v in pages.items() if args[-1].endswith(k)), "")))
    # The fixture swapped latest() for a stub, so run the real one from the script against the stubbed run().
    src = (Path(__file__).parent.parent / "deploy" / "hearth-fleet").read_text()
    ns = dict(env.__dict__)
    exec(compile(src[src.index("def latest("):src.index("# ---------- jobs")], "latest", "exec"), ns)
    assert ns["latest"](cfg) == {"t3@latest": "1.2.0", "https://example.test/linux_amd64.json": "1.7.0"}


def test_a_missing_tool_says_so(client, env):
    s = json.loads((env.out / "status.json").read_text())
    s["machines"]["box"]["tools"]["agy"] = {"current": None, "error": "sh: 1: agy: not found"}
    (env.out / "status.json").write_text(json.dumps(s))
    tools = client.get("/api/fleet", headers=H).json()["machines"][0]["tools"]
    assert [t["missing"] for t in tools] == [False, False, True]


def test_updater_that_changes_nothing_is_a_failure(env):
    env.after = {}
    env.do(env.load(), "box.update-codex")
    assert job(env, "box.update-codex")["state"] == "failed"
    assert "2.0.1 is out" in job(env, "box.update-codex")["message"]


def test_running_threads_stop_a_guarded_update(env):
    for threads, words in ((2, "2 threads are running"), (1, "1 thread is running"), (None, "Couldn't tell")):
        env.threads = threads
        env.do(env.load(), "box.update-t3")
        j = job(env, "box.update-t3")
        assert j["state"] == "busy" and words in j["message"]
    assert "t3 update" not in env.ran
    env.threads = 2
    env.do(env.load(), "box.update-t3.force")
    assert job(env, "box.update-t3")["message"] == "Updated from 1.0.0 to 1.1.0"


def test_actions_report_their_last_line(env):
    env.do(env.load(), "pc.wake")
    env.do(env.load(), "pc.bad")
    assert (job(env, "pc.wake")["state"], job(env, "pc.wake")["message"]) == ("ok", "awake")
    assert (job(env, "pc.bad")["state"], job(env, "pc.bad")["message"]) == ("failed", "nope")


def test_unreachable_machine_keeps_its_last_version(env):
    cfg = env.load()
    env.check_versions(cfg)
    real = env.on
    env.on = lambda m, command, timeout, stdin=None: (255, "ssh: connect to host 100.81.234.40 port 22: Connection timed out")
    env.check_versions(cfg)
    box = json.loads((env.out / "status.json").read_text())["machines"]["box"]["tools"]["codex"]
    assert box["current"] == "2.0.0" and "timed out" in box["error"]
    env.on = real
    env.endpoint = lambda m: "1.0.0"
    env.check_versions(cfg)
    env.endpoint = lambda m: None
    env.check_versions(cfg)
    app = json.loads((env.out / "status.json").read_text())["machines"]["pc"]["tools"]["app"]
    assert app["current"] == "1.0.0" and app["error"] == "not answering"


@pytest.fixture
def client(env, cfg, db, tmp_path, monkeypatch):
    env.check_versions(env.load())
    env.check_state(env.load())
    cfg.fleet_file, cfg.fleet_dir = str(tmp_path / "fleet.toml"), str(tmp_path / "out")
    app = create_app(cfg, db, start=False)
    app.state.token = "secret"
    app.state.sampler.state.tailscale = {"self": {"name": "box"}, "peers": [{"name": "pc", "online": False, "last_seen": 5}]}
    app.started = []
    monkeypatch.setattr(fl, "systemctl", lambda verb, unit, timeout=0, extra=(): (app.started.append(unit) or (True, "")))
    with TestClient(app) as c:
        yield c


def test_view(client):
    d = client.get("/api/fleet", headers=H).json()
    box, pc = d["machines"]
    assert d["updates"] == 3 and box["online"] and box["busy"] == 0
    assert [(t["id"], t["icon"], t["behind"], t["can_update"]) for t in box["tools"]] == [
        ("t3", "t3", True, True), ("codex", "codex", True, True), ("agy", "antigravity", True, True)]
    assert not pc["online"] and pc["last_seen"] == 5 and pc["tools"][0]["can_update"] is False
    assert "run" not in pc["actions"][0] and client.app.started == []  # state is fresh: nothing started


def test_a_stale_state_is_refreshed_once(client, env):
    s = json.loads((env.out / "status.json").read_text())
    (env.out / "status.json").write_text(json.dumps({**s, "state_ts": 1}))
    for _ in range(3):
        client.get("/api/fleet", headers=H)
    assert client.app.started == ["hearth-fleet@all.state.service"]


def test_only_configured_actions_start(client):
    post = lambda p, **j: client.post(f"/api/fleet/{p}", headers=H, json=j).status_code
    assert post("box/update-t3") == 200 and post("box/update-t3", force=True) == 200
    assert post("box/update-codex", force=True) == 200 and post("pc/wake") == 200 and post("check") == 200
    assert client.app.started == [f"hearth-fleet@{i}.service" for i in
                                  ("box.update-t3", "box.update-t3.force", "box.update-codex", "pc.wake", "all.versions")]
    assert post("pc/update-app") == 404 and post("pc/sleep") == 404 and post("nas/wake") == 404
    assert post("box/update-t3.force") == 404 and len(client.app.started) == 5
    assert client.post("/api/fleet/pc/wake").status_code == 401


def test_running_job_is_not_started_twice_and_a_lost_one_is_failed(client, env):
    p = env.out / "jobs" / "pc.wake.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps({"state": "running", "started": int(time.time())}))
    assert client.post("/api/fleet/pc/wake", headers=H, json={}).status_code == 409
    p.write_text(json.dumps({"state": "running", "started": 5}))
    assert client.get("/api/fleet", headers=H).json()["machines"][1]["actions"][0]["job"]["state"] == "failed"
    assert client.post("/api/fleet/pc/wake", headers=H, json={}).status_code == 200
