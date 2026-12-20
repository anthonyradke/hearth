"""Serves the web app (the Expo web export, copied to web_dir by install.sh) next to the API, so it needs no CORS.
The files are the same public code as the repo; everything private comes from /api, which checks who is asking."""
from __future__ import annotations
import os
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

router = APIRouter()
HEADERS = {
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                               "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; "
                               "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
}


@router.get("/{path:path}", include_in_schema=False)
def web(path: str, request: Request):
    root = os.path.realpath(request.app.state.cfg.web_dir)
    if path == "api" or path.startswith("api/") or not os.path.isfile(os.path.join(root, "index.html")):
        raise HTTPException(404, "not found")
    f = os.path.realpath(os.path.join(root, path))
    if path and f.startswith(root + os.sep) and os.path.isfile(f):
        hashed = path.startswith(("_expo/", "assets/"))  # the name changes with the content
        return FileResponse(f, headers={**HEADERS, "Cache-Control": "public, max-age=31536000, immutable" if hashed else "no-cache"})
    if "." in path.rsplit("/", 1)[-1] and path.startswith(("_expo/", "assets/")):
        raise HTTPException(404, "not found")
    return FileResponse(os.path.join(root, "index.html"), headers={**HEADERS, "Cache-Control": "no-cache"})  # a screen's URL
