"""Unit tests for plugin observe/diff without live Postgres/Redis."""

import pytest

from alibi_sdk.context import SpanContext, begin_span, end_span, get_buffer
from alibi_sdk.plugin import Plugin, SnapshotHandle
from alibi_sdk.plugins.redis_plugin import RedisPlugin
from alibi_sdk.plugins.sql import PostgresPlugin


def _span(mode="record"):
    return SpanContext(
        span_id="s1",
        request_id="r1",
        project_id="demo",
        mode=mode,
    )


@pytest.mark.asyncio
async def test_base_plugin_observe_from_buffer():
    plugin = Plugin()
    plugin.name = "x"
    tokens = begin_span(_span())
    buf = get_buffer()
    assert buf is not None
    buf.add_mutation(plugin="x", op="SET", target="k", before=None, after=1)
    buf.add_read(plugin="x", op="GET", target="k", result=1)
    buf.add_mutation(plugin="other", op="SET", target="z", after=2)
    obs = await plugin.observe(_span())
    end_span(tokens)
    assert len(obs["mutations"]) == 1
    assert obs["mutations"][0]["target"] == "k"
    assert len(obs["reads"]) == 1


@pytest.mark.asyncio
async def test_plugin_diff_detects_mismatch():
    plugin = Plugin()
    plugin.name = "x"
    result = await plugin.diff(
        _span("verify"),
        {"mutations": [{"plugin": "x", "op": "SET", "target": "a", "after": 1}], "reads": []},
        {"mutations": [{"plugin": "x", "op": "SET", "target": "a", "after": 2}], "reads": []},
    )
    assert result["passed"] is False
    assert result["entries"]


@pytest.mark.asyncio
async def test_postgres_plugin_target_and_mutation_detect():
    p = PostgresPlugin(connection_string=None, schema="alibi_sandbox")
    assert p._is_mutation("INSERT INTO orders VALUES ($1)")
    assert p._is_mutation("  update orders set status=$1")
    assert not p._is_mutation("SELECT * FROM orders")
    assert p._target_from_sql("INSERT INTO orders (id) VALUES ($1)") == "orders"
    assert p._qualify("SELECT * FROM orders") == 'SELECT * FROM "alibi_sandbox".orders'


@pytest.mark.asyncio
async def test_redis_key_prefix():
    r = RedisPlugin(url=None, prefix="alibi:", db=1)
    assert r._key("menu:v1") == "alibi:menu:v1"
    assert r._key("alibi:already") == "alibi:already"


@pytest.mark.asyncio
async def test_snapshot_handle_roundtrip_shape():
    handle = SnapshotHandle(
        plugin="postgres",
        ref="postgres://alibi_sandbox/inline",
        created_at="t",
        data={"tables": {"orders": []}},
    )
    assert handle.data["tables"]["orders"] == []
