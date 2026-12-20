"""FastAPI app. Run: uvicorn hearth.main:app --host 127.0.0.1 --port 8010 (config from $HEARTH_CONFIG)."""
from __future__ import annotations
import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI
from . import __version__, config
from .actions import router as actions_router
from .api import router
from .auth import load_readonly_token, load_token
from .db import DB
from .fleet import Fleet, router as fleet_router
from .sessions import Sessions, router as sessions_router
from .web import router as web_router
from .alerts import Alerts
from .sampler import Sampler


def create_app(cfg: config.Config | None = None, db: DB | None = None, start: bool = True) -> FastAPI:
    cfg = cfg or config.load()
    db = db or DB(cfg.db)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if start:
            app.state.sampler.start()
        yield
        app.state.sampler.stop()

    app = FastAPI(title="Hearth", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.cfg, app.state.db = cfg, db
    app.state.token = load_token(cfg.token_file)
    app.state.readonly_token = load_readonly_token(cfg.readonly_token_file, app.state.token)
    app.state.sessions = Sessions(db)
    app.state.fleet = Fleet(cfg.fleet_file, cfg.fleet_dir)
    app.state.alerts = Alerts(cfg, db)
    app.state.sampler = Sampler(cfg, db, alerts=app.state.alerts)
    app.include_router(router)
    app.include_router(actions_router)
    app.include_router(fleet_router)
    app.include_router(sessions_router)
    app.include_router(web_router)  # last: it answers every path the API doesn't
    return app


def app() -> FastAPI:
    """uvicorn --factory hearth.main:app"""
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    return create_app()
