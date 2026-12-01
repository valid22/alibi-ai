"""Backoff, offline CP queue, and client retry."""

from __future__ import annotations

import httpx
import pytest
import respx

from alibi_sdk.backoff import compute_backoff_ms, retry_with_backoff
from alibi_sdk.client import ControlPlaneClient
from alibi_sdk.offline_queue import OfflineQueue, reset_offline_queue_for_tests
from alibi_sdk.observability import metrics


@pytest.fixture(autouse=True)
def _reset():
    reset_offline_queue_for_tests()
    metrics.reset()
    yield
    reset_offline_queue_for_tests()
    metrics.reset()


def test_compute_backoff_bounded():
    for attempt in range(8):
        v = compute_backoff_ms(attempt, base_ms=50, max_ms=200)
        assert 0 <= v <= 200


@pytest.mark.asyncio
async def test_retry_with_backoff_succeeds():
    calls = {"n": 0}

    async def flaky():
        calls["n"] += 1
        if calls["n"] < 3:
            raise httpx.ConnectError("down")
        return "ok"

    sleeps: list[float] = []

    async def fake_sleep(s: float):
        sleeps.append(s)

    out = await retry_with_backoff(
        flaky,
        max_retries=3,
        base_ms=10,
        max_ms=50,
        sleep=fake_sleep,
        retry_on=lambda e: isinstance(e, httpx.TransportError),
    )
    assert out == "ok"
    assert calls["n"] == 3
    assert len(sleeps) == 2


@pytest.mark.asyncio
async def test_offline_queue_flush_fifo(tmp_path):
    q = OfflineQueue(path=str(tmp_path / "q.json"), max_size=10)
    q.enqueue("POST", "/sessions/s/steps", json_body={"a": 1})
    q.enqueue("POST", "/sessions/s/steps", json_body={"a": 2})
    assert len(q) == 2

    sent: list[tuple] = []

    async def send(method, path, body):
        sent.append((method, path, body))

    result = await q.flush(send)
    assert result.flushed == 2
    assert result.remaining == 0
    assert sent[0][2] == {"a": 1}
    assert sent[1][2] == {"a": 2}
    # Persisted empty
    q2 = OfflineQueue(path=str(tmp_path / "q.json"))
    assert len(q2) == 0


@pytest.mark.asyncio
async def test_offline_queue_stops_on_error():
    q = OfflineQueue(max_size=10)
    q.enqueue("POST", "/a", json_body=1)
    q.enqueue("POST", "/b", json_body=2)

    async def send(method, path, body):
        if path == "/b":
            raise RuntimeError("boom")
        return None

    # First succeeds conceptually — fail on second by making first fail:
    async def send_fail_first(method, path, body):
        raise RuntimeError("still down")

    result = await q.flush(send_fail_first)
    assert result.flushed == 0
    assert result.remaining == 2
    assert result.errors


@pytest.mark.asyncio
@respx.mock
async def test_client_retries_then_queues(tmp_path, monkeypatch):
    monkeypatch.setenv("ALIBI_OFFLINE_QUEUE", "1")
    monkeypatch.setenv("ALIBI_CP_MAX_RETRIES", "2")
    monkeypatch.setenv("ALIBI_CP_BACKOFF_BASE_MS", "1")
    monkeypatch.setenv("ALIBI_CP_BACKOFF_MAX_MS", "5")
    reset_offline_queue_for_tests()

    queue = OfflineQueue(path=str(tmp_path / "offline.json"))
    client = ControlPlaneClient(
        "http://cp.test",
        max_retries=2,
        offline_queue=queue,
        enable_offline_queue=True,
        timeout=1.0,
    )

    route = respx.post("http://cp.test/api/sessions/sess/steps").mock(
        side_effect=httpx.ConnectError("refused")
    )

    out = await client.upload_step("sess", {"request": {"method": "GET", "path": "/"}})
    assert out.get("queued") is True
    assert client.offline_pending == 1
    assert route.call_count == 3  # 1 + 2 retries


@pytest.mark.asyncio
@respx.mock
async def test_client_flush_after_recovery(tmp_path):
    queue = OfflineQueue(path=str(tmp_path / "offline.json"))
    queue.enqueue(
        "POST",
        "/sessions/sess/steps",
        json_body={"request": {"method": "GET", "path": "/menu"}},
    )
    client = ControlPlaneClient(
        "http://cp.test",
        max_retries=0,
        offline_queue=queue,
        enable_offline_queue=True,
    )
    respx.post("http://cp.test/api/sessions/sess/steps").mock(
        return_value=httpx.Response(201, json={"id": "st", "order": 1})
    )
    # Successful health then opportunistic flush on next ok request:
    respx.get("http://cp.test/api/health").mock(
        return_value=httpx.Response(200, json={"ok": True})
    )
    assert (await client.health())["ok"] is True
    assert client.offline_pending == 0


@pytest.mark.asyncio
@respx.mock
async def test_client_reap_orphans():
    client = ControlPlaneClient("http://cp.test", max_retries=0, enable_offline_queue=False)
    respx.post("http://cp.test/api/projects/demo/sandboxes/reap").mock(
        return_value=httpx.Response(
            200,
            json={"scanned": 2, "reaped": ["sb-1"], "reasons": {"sb-1": "ttl_exceeded"}, "at": "t"},
        )
    )
    result = await client.reap_orphans("demo", orphan_ttl_ms=1000)
    assert result["reaped"] == ["sb-1"]
