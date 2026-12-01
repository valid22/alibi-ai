"""Unit tests for Kafka / S3 / queue plugins (in-memory backends)."""

import pytest

from alibi_sdk.context import SpanContext, begin_span, end_span
from alibi_sdk.plugins.kafka_plugin import KafkaPlugin, _InMemoryKafka, create_kafka_plugin
from alibi_sdk.plugins.queue_plugin import (
    QueuePlugin,
    _InMemoryQueueStore,
    create_queue_plugin,
)
from alibi_sdk.plugins.s3_plugin import S3Plugin, _InMemoryS3, create_s3_plugin
from alibi_sdk.sandbox import SandboxBinding, reset_sandbox_binding, set_sandbox_binding


def _span(mode="record"):
    return SpanContext(
        span_id="s1",
        request_id="r1",
        project_id="demo",
        mode=mode,
    )


@pytest.mark.asyncio
async def test_kafka_produce_consume_observe_snapshot_restore():
    store = _InMemoryKafka()
    plugin = create_kafka_plugin(topic_prefix="alibi.", store=store)
    tokens = begin_span(_span())
    await plugin.produce("orders", {"id": 1}, key="o1")
    msgs = await plugin.consume("orders")
    obs = await plugin.observe(_span())
    end_span(tokens)

    assert len(msgs) == 1
    assert msgs[0]["value"]["id"] == 1
    assert len(obs["mutations"]) == 1
    assert obs["mutations"][0]["op"] == "PRODUCE"
    assert len(obs["reads"]) == 1

    handle = await plugin.snapshot(_span())
    assert "orders" in (handle.data or {}).get("topics", {})

    await plugin.produce("orders", {"id": 2})
    assert len(await plugin.consume("orders")) == 2

    await plugin.restore(_span(), handle)
    restored = await plugin.consume("orders")
    assert len(restored) == 1
    assert restored[0]["value"]["id"] == 1


@pytest.mark.asyncio
async def test_kafka_sandbox_prefix():
    store = _InMemoryKafka()
    plugin = KafkaPlugin(topic_prefix="alibi.", store=store)
    binding = SandboxBinding(
        id="sb1",
        project_id="demo",
        mode="schema_prefix",
        data_plane="schema_prefix",
        sql_schema="alibi_a",
        redis_prefix="alibi:a:",
        redis_db=1,
        extras={"kafka_prefix": "alibi.junnu."},
    )
    token = set_sandbox_binding(binding)
    try:
        await plugin.produce("events", {"ok": True})
        handle = await plugin.snapshot(_span())
        assert handle.data["prefix"] == "alibi.junnu."
        assert "events" in handle.data["topics"]
        assert "alibi.junnu.events" in store.topics
    finally:
        reset_sandbox_binding(token)


@pytest.mark.asyncio
async def test_s3_put_get_delete_snapshot_restore():
    store = _InMemoryS3()
    plugin = create_s3_plugin(bucket="demo", prefix="alibi/", store=store)
    tokens = begin_span(_span())
    await plugin.put("receipts/1.json", {"total": 9}, content_type="application/json")
    got = await plugin.get("receipts/1.json")
    listed = await plugin.list_objects(prefix="receipts/")
    obs = await plugin.observe(_span())
    end_span(tokens)

    assert got["body"]["total"] == 9
    assert listed == ["receipts/1.json"]
    assert any(m["op"] == "PUT" for m in obs["mutations"])
    assert any(r["op"] == "GET" for r in obs["reads"])

    handle = await plugin.snapshot(_span())
    await plugin.put("receipts/2.json", {"total": 2})
    await plugin.restore(_span(), handle)
    assert await plugin.get("receipts/2.json") is None
    assert (await plugin.get("receipts/1.json"))["body"]["total"] == 9

    tokens = begin_span(_span())
    assert await plugin.delete("receipts/1.json") is True
    obs2 = await plugin.observe(_span())
    end_span(tokens)
    assert obs2["mutations"][0]["op"] == "DELETE"


@pytest.mark.asyncio
async def test_queue_enqueue_dequeue_peek_restore():
    store = _InMemoryQueueStore()
    plugin = create_queue_plugin(queue_name="orders", prefix="alibi:", store=store)
    tokens = begin_span(_span())
    await plugin.enqueue({"sku": "latte"})
    await plugin.enqueue({"sku": "mocha"})
    peeked = await plugin.peek(limit=5)
    depth = await plugin.depth()
    msg = await plugin.dequeue()
    obs = await plugin.observe(_span())
    end_span(tokens)

    assert peeked[0]["sku"] == "latte"
    assert depth == 2
    assert msg["sku"] == "latte"
    assert any(m["op"] == "ENQUEUE" for m in obs["mutations"])
    assert any(m["op"] == "DEQUEUE" for m in obs["mutations"])

    handle = await plugin.snapshot(_span())
    await plugin.enqueue({"sku": "x"})
    await plugin.restore(_span(), handle)
    assert await plugin.depth() == 1
    assert (await plugin.peek())[0]["sku"] == "mocha"


@pytest.mark.asyncio
async def test_plugins_diff_mismatch():
    plugin = QueuePlugin(store=_InMemoryQueueStore())
    result = await plugin.diff(
        _span("verify"),
        {"mutations": [{"plugin": "queue", "op": "ENQUEUE", "target": "q", "after": 1}], "reads": []},
        {"mutations": [{"plugin": "queue", "op": "ENQUEUE", "target": "q", "after": 2}], "reads": []},
    )
    assert result["passed"] is False
