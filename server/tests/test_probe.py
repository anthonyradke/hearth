from hearth import config
from hearth.collectors import services as sv
import pytest


def test_probe_decides_health(monkeypatch):
    cfg = config.parse({"service": [{"unit": "app", "name": "App", "probe": "http://x"}]})
    monkeypatch.setattr(sv.subprocess, "run", lambda *a, **k: type("R", (), {"stdout": "Id=app.service\nActiveState=inactive\nUnitFileState=\n"})())
    for up, health in ((True, "ok"), (False, "down")):
        monkeypatch.setattr(sv, "probe", lambda url, up=up: up)
        assert sv.Services(cfg.services).collect()[0][0]["health"] == health


def test_probed_service_has_no_actions():
    with pytest.raises(ValueError):
        config.parse({"service": [{"unit": "a", "name": "A", "probe": "http://x", "actions": "restart"}]})
