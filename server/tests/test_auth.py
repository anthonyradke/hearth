"""The read-only token: only the allowlisted GET routes, refused on every other route, no way to act."""
import re
import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from hearth import actions, auth, config
from hearth.db import DB
from hearth.main import create_app

FULL = {"Authorization": "Bearer secret", "Tailscale-User-Login": "me@github"}
RO = {"Authorization": "Bearer read-only", "Tailscale-User-Login": "me@github"}


@pytest.fixture
def app(tmp_path, monkeypatch):
    cfg = config.parse({
        "owner": "me@github",
        "token_file": str(tmp_path / "token"), "readonly_token_file": str(tmp_path / "token-readonly"),
        "service": [{"unit": "valheim", "name": "Valheim", "actions": "full"},
                    {"unit": "tally", "name": "Tally", "actions": "restart"}],
        "game": [{"id": "vh", "kind": "valheim", "name": "W", "unit": "valheim", "lists_dir": str(tmp_path)},
                 {"id": "mc", "kind": "minecraft", "name": "M", "unit": "minecraft", "rcon_port": 1, "rcon_password": "x"}],
    })
    (tmp_path / "token").write_text("secret\n")
    (tmp_path / "token-readonly").write_text("read-only\n")
    calls = []
    monkeypatch.setattr(actions, "systemctl", lambda verb, unit, **k: (calls.append((verb, unit)) or (True, "")))
    app = create_app(cfg, DB(":memory:"), start=False)
    app.state.sampler.refresh_services = lambda: None
    app.calls = calls
    return app


@pytest.fixture
def client(app):
    with TestClient(app) as c:
        yield c


def routes(app):
    """Every (method, template, concrete path) the app serves, path parameters filled with plausible values."""
    fill = {"hid": app.state.cfg.name, "unit": "valheim", "verb": "restart", "gid": "vh", "name": "admin",
            "sid": "76561198000000001", "mid": "box", "action": "wake", "path": "devices"}
    out = []

    def walk(rs):
        for r in rs:
            if hasattr(r, "original_router"):  # an included router (FastAPI keeps its routes there)
                walk(r.original_router.routes)
            elif isinstance(r, APIRoute):
                path = re.sub(r"\{(\w+)(:\w+)?\}", lambda m: fill[m.group(1)], r.path)
                out.extend((m, r.path, path) for m in r.methods)
    walk(app.routes)
    assert len(out) >= 20  # the walk found the real route table
    return out


def test_tokens_load_from_files(app):
    assert app.state.token == "secret" and app.state.readonly_token == "read-only"


def test_allowlist_is_get_only_and_exists(app):
    served = {(m, t) for m, t, _ in routes(app)}
    assert auth.READONLY_ROUTES <= served
    assert all(m == "GET" for m, _ in auth.READONLY_ROUTES)


def test_readonly_token_opens_allowlisted_routes(client):
    for _, path in sorted(auth.READONLY_ROUTES):
        path = path.replace("{hid}", client.app.state.cfg.name)
        assert client.get(path, headers=RO).status_code == 200, path


def test_readonly_token_refused_everywhere_else(app, client):
    checked = 0
    for method, template, path in routes(app):
        if (method, template) in auth.READONLY_ROUTES or template == "/api/ping":
            continue
        if template in ("/api/pair", "/{path:path}"):
            continue  # open without a token on purpose: a one-time code (test_web.py), and the app's public files
        body = {"command": "list"} if template.endswith("/rcon") else {"id": "76561198000000001"}
        r = client.request(method, path, headers=RO, json=body if method != "GET" else None)
        assert r.status_code == 403, (method, path, r.status_code)
        assert r.json()["detail"] == "the read-only token can't use this route"
        checked += 1
    assert checked >= 15
    assert app.calls == []
    assert client.app.state.db.audits() == []


def test_readonly_token_needs_the_owner_login(client):
    assert client.get("/api/hosts", headers={"Authorization": "Bearer read-only"}).status_code == 403
    bad = {**RO, "Tailscale-User-Login": "someone@github"}
    assert client.get("/api/hosts", headers=bad).status_code == 403


def test_near_misses_are_refused(client):
    assert client.get("/api/hosts", headers={**RO, "Authorization": "Bearer read-onl"}).status_code == 401
    assert client.get("/api/hosts", headers={**RO, "Authorization": "read-only"}).status_code == 401
    assert client.get("/api/hosts", headers={**RO, "Authorization": "Bearer "}).status_code == 401
    # Route templates, not raw URLs, decide: a path that only looks like an allowed one is still refused.
    assert client.get("/api/services/valheim", headers=RO).status_code == 403
    assert client.get("/api/hosts/../alerts", headers=RO).status_code in (403, 404)


def test_full_token_still_opens_everything(app, client):
    assert client.get("/api/alerts", headers=FULL).status_code == 200
    assert client.get("/api/overview", headers=FULL).status_code == 200
    assert client.post("/api/services/tally/restart", headers=FULL).status_code == 200
    assert app.calls == [("restart", "tally")]


def test_readonly_token_equal_to_full_is_disabled(tmp_path):
    (tmp_path / "a").write_text("same\n")
    (tmp_path / "b").write_text("same\n")
    assert auth.load_readonly_token(str(tmp_path / "b"), "same") == ""
    assert auth.load_readonly_token(str(tmp_path / "missing"), "same") == ""


def test_missing_readonly_file_opens_nothing(tmp_path, cfg):
    cfg.token_file, cfg.readonly_token_file = str(tmp_path / "token"), str(tmp_path / "nope")
    (tmp_path / "token").write_text("secret\n")
    app = create_app(cfg, DB(":memory:"), start=False)
    with TestClient(app) as c:
        assert c.get("/api/hosts", headers={"Authorization": "Bearer ", "Tailscale-User-Login": "me@github"}).status_code == 401
        assert c.get("/api/hosts", headers=FULL).status_code == 200
