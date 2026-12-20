"""Browsers signed in to the web app. Pairing: a signed-in device (or `sudo ./install.sh pair` on the server) makes a
short code that works once, for ten minutes; the new browser trades it for its own token, kept in that browser's
storage for Hearth's origin only. (Not a cookie: cookies are shared by every port on the host name, so other apps
served from the same machine would receive it.) Only a hash of each token is stored here, and each can be revoked.

A session opens what the full token opens. It still needs the owner's Tailscale login, like everything else."""
from __future__ import annotations
import hashlib, secrets, threading, time
from typing import Annotated
from fastapi import APIRouter, Body, Depends, HTTPException, Request
from .auth import check, owner_login

CODE_TTL = 600
MAX_TRIES = 8         # wrong codes before every open code is thrown away
ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"   # no 0/O, 1/I/L
KEY = "web_sessions"
Who = Annotated[str, Depends(check)]
router = APIRouter(prefix="/api")


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Sessions:
    def __init__(self, db):
        self.db = db
        self.lock = threading.Lock()
        self.codes: dict[str, float] = {}
        self.tries = 0

    def new_code(self) -> str:
        code = "".join(secrets.choice(ALPHABET) for _ in range(8))
        with self.lock:
            now = time.time()
            self.codes = {c: t for c, t in self.codes.items() if t > now}
            self.codes[digest(code)] = now + CODE_TTL
            self.tries = 0
        return code

    def redeem(self, code: str, label: str) -> str | None:
        clean = "".join(ch for ch in code.upper() if ch.isalnum())
        with self.lock:
            if self.codes.pop(digest(clean), 0) < time.time():
                self.tries += 1
                if self.tries >= MAX_TRIES:
                    self.codes.clear()
                return None
            token = secrets.token_urlsafe(32)
            all_ = self.db.get(KEY, {})
            now = int(time.time())
            all_[digest(token)] = {"label": label[:60], "created": now, "seen": now}
            self.db.put(KEY, all_)
            return token

    def valid(self, token: str) -> bool:
        if not token:
            return False
        d = digest(token)
        with self.lock:
            all_ = self.db.get(KEY, {})
            s = all_.get(d)
            if not s:
                return False
            if time.time() - s["seen"] > 3600:
                s["seen"] = int(time.time())
                self.db.put(KEY, all_)
        return True

    def list(self) -> list[dict]:
        return sorted(({"id": d[:16], **s} for d, s in self.db.get(KEY, {}).items()), key=lambda s: -s["seen"])

    def revoke(self, sid: str) -> bool:
        with self.lock:
            all_ = self.db.get(KEY, {})
            keep = {d: s for d, s in all_.items() if d[:16] != sid}
            self.db.put(KEY, keep)
        return len(keep) != len(all_)


@router.post("/pair")
def pair(request: Request, code: str = Body(..., embed=True, min_length=4, max_length=40),
         label: str = Body("Browser", embed=True, max_length=200)):
    """The one action without a token: needs the owner's login and a live code."""
    who = owner_login(request)
    token = request.app.state.sessions.redeem(code, label)
    request.app.state.db.audit(who, "sign-in", label[:60], "ok" if token else "failed")
    if not token:
        raise HTTPException(401, "That code isn't valid any more. Codes work once, for ten minutes.")
    return {"token": token}


@router.post("/pair/new")
def pair_new(request: Request, who: Who):
    code = request.app.state.sessions.new_code()
    request.app.state.db.audit(who, "pair-code", "web", "ok")
    return {"code": f"{code[:4]}-{code[4:]}", "expires": int(time.time()) + CODE_TTL}


@router.get("/sessions")
def sessions(request: Request, who: Who):
    mine = digest(request.headers.get("authorization", "")[7:].strip())[:16]
    return {"sessions": [{**s, "current": s["id"] == mine} for s in request.app.state.sessions.list()]}


@router.delete("/sessions/{sid}")
def revoke(sid: str, request: Request, who: Who):
    if not request.app.state.sessions.revoke(sid):
        raise HTTPException(404, "unknown device")
    request.app.state.db.audit(who, "sign-out", sid, "ok")
    return {"ok": True}
