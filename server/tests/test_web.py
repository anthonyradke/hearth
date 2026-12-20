"""Browser sign-in (sessions.py) and the web app's files (web.py)."""
import pytest
from fastapi.testclient import TestClient
from hearth import sessions
from hearth.main import create_app

OWNER = {"Tailscale-User-Login": "me@github"}
FULL = {"Authorization": "Bearer secret", **OWNER}


@pytest.fixture
def client(cfg, db, tmp_path):
    web = tmp_path / "web"
    (web / "_expo").mkdir(parents=True)
    (web / "index.html").write_text("<title>Hearth</title>")
    (web / "_expo" / "a.js").write_text("1")
    (tmp_path / "secret.txt").write_text("no")
    cfg.web_dir, cfg.fleet_file = str(web), str(tmp_path / "none.toml")
    app = create_app(cfg, db, start=False)
    app.state.token = "secret"
    with TestClient(app) as c:
        yield c


def pair(client, **kw):
    code = client.post("/api/pair/new", headers=FULL).json()["code"]
    return code, client.post("/api/pair", headers=OWNER, json={"code": code, "label": "iPhone", **kw})


def test_pairing_gives_a_working_revocable_token(client):
    code, r = pair(client)
    token = {"Authorization": f"Bearer {r.json()['token']}", **OWNER}
    assert client.get("/api/overview", headers=token).status_code == 200
    s = client.get("/api/sessions", headers=token).json()["sessions"]
    assert [(x["label"], x["current"]) for x in s] == [("iPhone", True)]
    assert client.get("/api/overview", headers={**token, "Tailscale-User-Login": "x@github"}).status_code == 403
    assert client.delete(f"/api/sessions/{s[0]['id']}", headers=FULL).status_code == 200
    assert client.get("/api/overview", headers=token).status_code == 401


def test_code_works_once_and_however_its_typed(client):
    code = client.post("/api/pair/new", headers=FULL).json()["code"]
    assert client.post("/api/pair", headers=OWNER, json={"code": code.lower().replace("-", " ")}).status_code == 200
    assert client.post("/api/pair", headers=OWNER, json={"code": code}).status_code == 401


def test_pairing_needs_the_owner_and_a_live_code(client, monkeypatch):
    code = client.post("/api/pair/new", headers=FULL).json()["code"]
    assert client.post("/api/pair", json={"code": code}).status_code == 403
    assert client.post("/api/pair/new", headers=OWNER).status_code == 401
    real = sessions.time.time
    monkeypatch.setattr(sessions.time, "time", lambda: real() + sessions.CODE_TTL + 1)
    assert client.post("/api/pair", headers=OWNER, json={"code": code}).status_code == 401


def test_guessing_throws_the_codes_away(client):
    code = client.post("/api/pair/new", headers=FULL).json()["code"]
    for _ in range(sessions.MAX_TRIES):
        assert client.post("/api/pair", headers=OWNER, json={"code": "AAAAAAAA"}).status_code == 401
    assert client.post("/api/pair", headers=OWNER, json={"code": code}).status_code == 401


def test_tokens_are_stored_hashed(client):
    _, r = pair(client)
    raw = str([tuple(x) for x in client.app.state.db.q("SELECT * FROM kv")] + client.app.state.db.audits())
    assert r.json()["token"] not in raw


def test_web_files(client):
    for path in ("/", "/devices", "/service/h5%2Fvalheim.service"):
        r = client.get(path)
        assert r.status_code == 200 and "Hearth" in r.text and r.headers["cache-control"] == "no-cache"
        assert "script-src 'self'" in r.headers["content-security-policy"]
    assert "immutable" in client.get("/_expo/a.js").headers["cache-control"]
    assert client.get("/_expo/gone.js").status_code == 404
    assert client.get("/api/nope").status_code == 404 and client.get("/api").status_code == 404
    for path in ("/%2e%2e/secret.txt", "/..%2fsecret.txt", "/_expo/..%2f..%2fsecret.txt"):
        assert "no" != client.get(path).text
