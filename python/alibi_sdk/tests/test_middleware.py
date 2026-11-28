import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from alibi_sdk import alibi


@pytest.fixture(autouse=True)
def _reset_env(monkeypatch):
    monkeypatch.delenv("ALIBI_MODE", raising=False)
    alibi.options = None
    yield


def _app() -> FastAPI:
    alibi.init(project="demo")
    app = FastAPI()
    app.middleware("http")(alibi.middleware)

    @app.get("/ping")
    def ping():
        return {"ok": True}

    return app


def test_mode_off_passthrough():
    client = TestClient(_app())
    res = client.get("/ping")
    assert res.status_code == 200
    assert res.json() == {"ok": True}
    assert "x-alibi-span-id" not in res.headers


def test_mode_record_sets_span_header(monkeypatch):
    monkeypatch.setenv("ALIBI_MODE", "record")
    client = TestClient(_app())
    res = client.get("/ping", headers={"x-alibi-sandbox": "1"})
    assert res.status_code == 200
    assert "x-alibi-span-id" in res.headers
