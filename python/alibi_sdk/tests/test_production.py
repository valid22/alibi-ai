"""Production foundations — redaction, observability, sandbox pin, SQLAlchemy hooks."""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from alibi_sdk import alibi, metrics, redact_sql, redact_value, require_pinned_binding
from alibi_sdk.observability import span
from alibi_sdk.plugins.sqlalchemy_plugin import SQLAlchemyPlugin, create_sqlalchemy_plugin
from alibi_sdk.sandbox import (
    SandboxBinding,
    SandboxSafetyError,
    connection_pin_key,
    reset_sandbox_binding,
    set_sandbox_binding,
)


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    monkeypatch.delenv("ALIBI_MODE", raising=False)
    monkeypatch.delenv("ALIBI_FAIL_CLOSED", raising=False)
    alibi.options = None
    alibi.reset_verify_state()
    metrics.reset()
    yield


def test_redact_value_secrets():
    payload = {
        "user": "alice",
        "password": "hunter2",
        "nested": {"api_key": "sk-live", "ok": 1},
    }
    out = redact_value(payload)
    assert out["password"] == "[REDACTED]"
    assert out["nested"]["api_key"] == "[REDACTED]"
    assert out["nested"]["ok"] == 1
    assert out["user"] == "alice"


def test_redact_sql():
    sql = "UPDATE users SET password='hunter2' WHERE id=1"
    assert "hunter2" not in redact_sql(sql)
    assert "[REDACTED]" in redact_sql(sql)


def test_require_pinned_binding_fail_closed():
    with pytest.raises(SandboxSafetyError):
        require_pinned_binding()
    token = set_sandbox_binding(
        SandboxBinding(
            id="sb-1",
            project_id="demo",
            mode="schema_prefix",
            data_plane="schema_prefix",
            sql_schema="alibi_s1",
        )
    )
    try:
        b = require_pinned_binding(expected_id="sb-1")
        assert b.sql_schema == "alibi_s1"
        with pytest.raises(SandboxSafetyError):
            require_pinned_binding(expected_id="other")
    finally:
        reset_sandbox_binding(token)


def test_connection_pin_key_distinct():
    a = SandboxBinding(
        id="a",
        project_id="demo",
        mode="schema_prefix",
        data_plane="schema_prefix",
        sql_schema="alibi_a",
        redis_prefix="alibi:a:",
        redis_db=1,
    )
    b = SandboxBinding(
        id="b",
        project_id="demo",
        mode="schema_prefix",
        data_plane="schema_prefix",
        sql_schema="alibi_b",
        redis_prefix="alibi:b:",
        redis_db=2,
    )
    assert connection_pin_key(a, kind="sql") != connection_pin_key(b, kind="sql")
    assert connection_pin_key(a, kind="redis") != connection_pin_key(b, kind="redis")


def test_observability_span_and_metrics():
    with span("restore", attributes={"plugin": "postgres"}):
        pass
    snap = metrics.snapshot()
    assert snap["counters"].get("restore.count") == 1
    assert any(s["name"] == "alibi.restore.duration_ms" for s in snap["samples"]) or any(
        s["name"].endswith("duration_ms") for s in snap["samples"]
    )


def test_fail_closed_verify_rejects_unmarked(monkeypatch):
    monkeypatch.setenv("ALIBI_MODE", "verify")
    alibi.init(project="demo", fail_closed=True)
    app = FastAPI()
    app.middleware("http")(alibi.middleware)

    @app.get("/ping")
    def ping():
        return {"ok": True}

    client = TestClient(app)
    res = client.get("/ping")
    assert res.status_code == 403


def test_sqlalchemy_plugin_factory_without_engine():
    plugin = create_sqlalchemy_plugin(fail_closed=True)
    assert isinstance(plugin, SQLAlchemyPlugin)
    assert plugin.name == "postgres"
    assert plugin._listening is False


def test_record_redacts_password_in_body(monkeypatch):
    import httpx
    import respx

    monkeypatch.setenv("ALIBI_MODE", "record")
    monkeypatch.setenv("ALIBI_SESSION_ID", "sess-redact")

    @respx.mock
    def _run():
        route = respx.post("http://cp.test/api/sessions/sess-redact/steps").mock(
            return_value=httpx.Response(201, json={"id": "s1", "order": 1})
        )
        alibi.init(
            project="demo",
            plugins=[],
            control_plane_url="http://cp.test",
            redact=True,
        )
        app = FastAPI()
        app.middleware("http")(alibi.middleware)

        @app.post("/login")
        def login(payload: dict):
            return {"ok": True}

        client = TestClient(app)
        res = client.post(
            "/login",
            headers={"x-alibi-sandbox": "1"},
            json={"user": "alice", "password": "hunter2"},
        )
        assert res.status_code == 200
        assert route.called
        import json

        body = json.loads(route.calls.last.request.content)
        assert body["request"]["body"]["password"] == "[REDACTED]"
        assert body["request"]["body"]["user"] == "alice"

    _run()
