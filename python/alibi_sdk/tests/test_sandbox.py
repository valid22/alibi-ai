"""Sandbox binding + concurrent isolation (Junnu ≠ Laddu)."""

import httpx
import pytest
import respx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from alibi_sdk import alibi
from alibi_sdk.plugins.sql import PostgresPlugin
from alibi_sdk.sandbox import (
    SandboxBinding,
    get_sandbox_binding,
    reset_sandbox_binding,
    set_sandbox_binding,
)


def test_binding_from_api():
    b = SandboxBinding.from_api(
        {
            "id": "sb-1",
            "projectId": "demo",
            "mode": "schema_prefix",
            "dataPlane": "schema_prefix",
            "sql": {"schema": "alibi_s1", "connectionString": "postgres://x"},
            "redis": {"prefix": "alibi:s1:", "db": 1, "url": "redis://x/1"},
            "recorder": "junnu",
        }
    )
    assert b.id == "sb-1"
    assert b.sql_schema == "alibi_s1"
    assert b.redis_prefix == "alibi:s1:"
    assert b.recorder == "junnu"


def test_binding_from_api_k8s_and_branch():
    k8s = SandboxBinding.from_api(
        {
            "id": "sb-k",
            "projectId": "demo",
            "mode": "k8s_job",
            "dataPlane": "k8s_job",
            "sql": {
                "schema": "alibi_sandbox",
                "connectionString": "postgres://alibi@127.0.0.1:30011/alibi_sandbox",
            },
            "redis": {"prefix": "alibi:", "db": 1, "url": "redis://127.0.0.1:30111/1"},
            "k8s": {
                "namespace": "alibi-sandboxes",
                "jobName": "alibi-sbx-k1",
                "status": "logical",
            },
        }
    )
    assert k8s.mode == "k8s_job"
    assert k8s.k8s is not None
    assert k8s.k8s["jobName"] == "alibi-sbx-k1"
    assert "30011" in (k8s.sql_connection_string or "")

    br = SandboxBinding.from_api(
        {
            "id": "sb-b",
            "projectId": "demo",
            "mode": "branch_db",
            "dataPlane": "branch_db",
            "sql": {
                "schema": "public",
                "database": "alibi_br_b1",
                "connectionString": "postgres://x/alibi_br_b1",
            },
            "redis": {"prefix": "alibi:br_b1:", "db": 1},
            "branch": {
                "provider": "local",
                "branchId": "br-b1-deadbeef",
                "status": "local:created",
            },
        }
    )
    assert br.mode == "branch_db"
    assert br.branch is not None
    assert br.branch["provider"] == "local"
    assert br.redis_prefix == "alibi:br_b1:"
    assert br.sql_database == "alibi_br_b1"


def test_plugin_uses_binding_schema():
    plugin = PostgresPlugin(connection_string="postgres://local/db", schema="alibi_sandbox")
    assert plugin.active_schema() == "alibi_sandbox"
    token = set_sandbox_binding(
        SandboxBinding(
            id="a",
            project_id="demo",
            mode="schema_prefix",
            data_plane="schema_prefix",
            sql_schema="alibi_s9",
            redis_prefix="alibi:s9:",
        )
    )
    try:
        assert plugin.active_schema() == "alibi_s9"
        assert plugin._qualify("SELECT * FROM orders").startswith(
            'SELECT * FROM "alibi_s9".orders'
        )
    finally:
        reset_sandbox_binding(token)
    assert get_sandbox_binding() is None


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    monkeypatch.delenv("ALIBI_MODE", raising=False)
    alibi.options = None
    alibi.reset_verify_state()
    yield


@respx.mock
def test_middleware_binds_sandbox_id(monkeypatch):
    monkeypatch.setenv("ALIBI_MODE", "record")
    respx.get("http://cp.test/api/sandboxes/sb-junnu").mock(
        return_value=httpx.Response(
            200,
            json={
                "id": "sb-junnu",
                "projectId": "demo",
                "mode": "schema_prefix",
                "dataPlane": "schema_prefix",
                "sql": {"schema": "alibi_junnu"},
                "redis": {"prefix": "alibi:junnu:", "db": 1},
                "recorder": "junnu",
            },
        )
    )
    respx.post("http://cp.test/api/sessions/sess/steps").mock(
        return_value=httpx.Response(201, json={"id": "st", "order": 1})
    )

    seen = {}

    alibi.init(project="demo", control_plane_url="http://cp.test", session_id="sess")
    app = FastAPI()
    app.middleware("http")(alibi.middleware)

    @app.get("/who")
    def who():
        b = get_sandbox_binding()
        seen["schema"] = b.sql_schema if b else None
        seen["id"] = b.id if b else None
        return {"ok": True}

    client = TestClient(app)
    res = client.get(
        "/who",
        headers={
            "x-alibi-sandbox": "1",
            "x-alibi-sandbox-id": "sb-junnu",
        },
    )
    assert res.status_code == 200
    assert res.headers.get("x-alibi-sandbox-id") == "sb-junnu"
    assert seen["id"] == "sb-junnu"
    assert seen["schema"] == "alibi_junnu"
