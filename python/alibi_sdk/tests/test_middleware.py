import json

import httpx
import pytest
import respx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from alibi_sdk import Plugin, alibi
from alibi_sdk.context import get_buffer
from alibi_sdk.plugin import SnapshotHandle


@pytest.fixture(autouse=True)
def _reset_env(monkeypatch):
    monkeypatch.delenv("ALIBI_MODE", raising=False)
    monkeypatch.delenv("ALIBI_SESSION_ID", raising=False)
    monkeypatch.delenv("ALIBI_RUN_ID", raising=False)
    monkeypatch.delenv("ALIBI_CASE_ID", raising=False)
    monkeypatch.delenv("ALIBI_RECORD_ALL", raising=False)
    monkeypatch.delenv("ALIBI_CONTROL_PLANE_URL", raising=False)
    alibi.options = None
    alibi.reset_verify_state()
    yield


class RecordingPlugin(Plugin):
    name = "mem"

    def __init__(self) -> None:
        self.restored = 0
        self._data = {"value": 1}

    async def observe(self, span):
        buf = get_buffer()
        if buf is not None and not any(m.get("plugin") == self.name for m in buf.mutations):
            # Handlers may have already written; if empty, emit a synthetic mutation
            pass
        return await super().observe(span)

    async def snapshot(self, span):
        return SnapshotHandle(
            plugin=self.name,
            ref="mem://1",
            created_at="2020-01-01T00:00:00Z",
            data=dict(self._data),
        )

    async def restore(self, span, handle):
        self.restored += 1
        if handle.data:
            self._data = dict(handle.data)


def _app(plugins=None) -> FastAPI:
    alibi.init(
        project="demo",
        plugins=plugins or [],
        control_plane_url="http://cp.test",
    )
    app = FastAPI()
    app.middleware("http")(alibi.middleware)

    @app.get("/ping")
    def ping():
        return {"ok": True}

    @app.post("/echo")
    async def echo(payload: dict):
        buf = get_buffer()
        if buf is not None:
            buf.add_mutation(
                plugin="mem",
                op="SET",
                target="echo",
                before=None,
                after=payload,
            )
        return payload

    return app


def test_mode_off_passthrough():
    client = TestClient(_app())
    res = client.get("/ping")
    assert res.status_code == 200
    assert res.json() == {"ok": True}
    assert "x-alibi-span-id" not in res.headers


def test_mode_record_requires_sandbox_fail_closed(monkeypatch):
    monkeypatch.setenv("ALIBI_MODE", "record")
    client = TestClient(_app())
    res = client.get("/ping")
    assert res.status_code == 403
    assert res.json()["error"].startswith("sandbox header required")


def test_public_paths_skip_fail_closed(monkeypatch):
    monkeypatch.setenv("ALIBI_MODE", "record")
    alibi.init(
        project="demo",
        plugins=[],
        control_plane_url="http://cp.test",
        public_paths=("/", "/static"),
    )
    app = FastAPI()
    app.middleware("http")(alibi.middleware)

    @app.get("/")
    def home():
        return {"shop": True}

    @app.get("/static/app.js")
    def asset():
        return {"js": True}

    @app.get("/menu")
    def menu():
        return {"items": []}

    client = TestClient(app)
    assert client.get("/").status_code == 200
    assert client.get("/static/app.js").status_code == 200
    denied = client.get("/menu")
    assert denied.status_code == 403
    assert denied.json()["error"].startswith("sandbox header required")


def test_mode_record_allow_unmarked_when_fail_closed_off(monkeypatch):
    monkeypatch.setenv("ALIBI_MODE", "record")
    monkeypatch.setenv("ALIBI_FAIL_CLOSED", "0")
    alibi.init(project="demo", plugins=[], control_plane_url="http://cp.test", fail_closed=False)
    app = FastAPI()
    app.middleware("http")(alibi.middleware)

    @app.get("/ping")
    def ping():
        return {"ok": True}

    client = TestClient(app)
    res = client.get("/ping")
    assert res.status_code == 200
    assert "x-alibi-span-id" not in res.headers


def test_mode_record_sets_span_header(monkeypatch):
    monkeypatch.setenv("ALIBI_MODE", "record")
    client = TestClient(_app())
    res = client.get("/ping", headers={"x-alibi-sandbox": "1"})
    assert res.status_code == 200
    assert "x-alibi-span-id" in res.headers


@respx.mock
def test_record_uploads_step(monkeypatch):
    monkeypatch.setenv("ALIBI_MODE", "record")
    monkeypatch.setenv("ALIBI_SESSION_ID", "sess-1")
    route = respx.post("http://cp.test/api/sessions/sess-1/steps").mock(
        return_value=httpx.Response(201, json={"id": "step-1", "order": 1})
    )
    plugin = RecordingPlugin()
    client = TestClient(_app([plugin]))
    res = client.post(
        "/echo",
        headers={"x-alibi-sandbox": "1", "content-type": "application/json"},
        json={"drinkId": "latte"},
    )
    assert res.status_code == 200
    assert route.called
    body = json.loads(route.calls.last.request.content)
    assert body["request"]["method"] == "POST"
    assert body["request"]["path"] == "/echo"
    assert body["response"]["status"] == 200
    assert any(m["target"] == "echo" for m in body["mutations"])


@respx.mock
def test_verify_restores_and_reports(monkeypatch):
    monkeypatch.setenv("ALIBI_MODE", "verify")
    monkeypatch.setenv("ALIBI_RUN_ID", "run-1")
    monkeypatch.setenv("ALIBI_CASE_ID", "case-1")

    respx.get("http://cp.test/api/projects/demo").mock(
        return_value=httpx.Response(
            200,
            json={"id": "demo", "activeBaselineId": "b1"},
        )
    )
    respx.get("http://cp.test/api/projects/demo/baselines").mock(
        return_value=httpx.Response(
            200,
            json=[
                {
                    "id": "b1",
                    "version": 1,
                    "snapshot": {"mem": {"value": 9}},
                }
            ],
        )
    )
    respx.get("http://cp.test/api/cases/case-1").mock(
        return_value=httpx.Response(
            200,
            json={
                "id": "case-1",
                "steps": [
                    {
                        "id": "s1",
                        "order": 1,
                        "request": {"method": "POST", "path": "/echo"},
                        "response": {"status": 200},
                        "mutations": [
                            {
                                "plugin": "mem",
                                "op": "SET",
                                "target": "echo",
                                "before": None,
                                "after": {"drinkId": "latte"},
                            }
                        ],
                        "reads": [],
                        "ignoreRules": [],
                    }
                ],
            },
        )
    )
    report = respx.post("http://cp.test/api/runs/run-1/steps").mock(
        return_value=httpx.Response(201, json={"id": "run-1"})
    )

    plugin = RecordingPlugin()
    client = TestClient(_app([plugin]))
    res = client.post(
        "/echo",
        headers={"x-alibi-sandbox": "1"},
        json={"drinkId": "latte"},
    )
    assert res.status_code == 200
    assert plugin.restored == 1
    assert report.called
    payload = json.loads(report.calls.last.request.content)
    assert payload["passed"] is True
