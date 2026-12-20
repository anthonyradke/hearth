"""Two layers. (1) A bearer token generated at install. (2) The Tailscale-User-Login header that Tailscale Serve sets
on every tailnet request must match the configured owner, so the token alone isn't enough from another person's
device. Serve strips any client-sent copy of that header, so it can't be forged through Serve.

A browser signed in to the web app has a token of its own (sessions.py), which opens what the full token opens and can
be revoked by itself.

There are two tokens. The full token (the app's) opens every route. The read-only token (readonly_token_file, for
local collectors) opens only the GET routes in READONLY_ROUTES and is refused with 403 everywhere else: actions,
RCON, list edits, the test alert, and the read routes that carry secrets or personal data (journal lines, the ntfy
topic, player names and IDs, tailnet peers, the public IP). It has no way to become the full token."""
from __future__ import annotations
import hmac
import logging
from fastapi import HTTPException, Request

log = logging.getLogger(__name__)

# (method, route template). Matched against the route FastAPI resolved, never the raw URL. Every route here only
# reads the sampler's cached state, so a GET has no side effects. Add a route only after checking that.
READONLY_ROUTES = frozenset({
    ("GET", "/api/hosts"),
    ("GET", "/api/hosts/{hid}"),
    ("GET", "/api/services"),
    ("GET", "/api/backups"),
    ("GET", "/api/issues"),
})


def load_token(path: str) -> str:
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return ""


def load_readonly_token(path: str, full: str) -> str:
    """The read-only token, or "" (disabled) if it's missing or the same as the full token."""
    token = load_token(path)
    if token and full and hmac.compare_digest(token, full):
        log.warning("the read-only token equals the full token; read-only access is disabled")
        return ""
    return token


def _matches(got: str, token: str) -> bool:
    return bool(token) and hmac.compare_digest(got, token)


def owner_login(request: Request) -> str:
    """The Tailscale login Serve added, which must be the owner's. "local" when no owner is configured."""
    login = request.headers.get("tailscale-user-login", "")
    owner = request.app.state.cfg.owner
    if owner and login != owner:
        raise HTTPException(403, "not the owner's tailnet login")
    return login or "local"


def check(request: Request) -> str:
    """Returns who is asking (their Tailscale login, or "local"). Raises 401/403."""
    app = request.app.state
    got = request.headers.get("authorization", "")
    presented = got[7:].strip() if got.startswith("Bearer ") else ""
    # Compare against both tokens every time, so timing doesn't say which one (if either) was close.
    full = _matches(presented, app.token)
    readonly = _matches(presented, getattr(app, "readonly_token", ""))
    sessions = getattr(app, "sessions", None)
    if not full and not readonly and sessions is not None and sessions.valid(presented):
        full = True
    if not presented or not (full or readonly):
        raise HTTPException(401, "bad or missing token")
    login = owner_login(request)
    if not full:
        route = request.scope.get("route")
        if (request.method, getattr(route, "path", None)) not in READONLY_ROUTES:
            raise HTTPException(403, "the read-only token can't use this route")
    return login
