"""Commit/rollback-aware observation for the SQLAlchemy plugin.

Junnu opens a transaction, mutates rows, then either rolls back (observe stays
empty) or commits (mutations land in the span buffer). SAVEPOINT semantics are
nested: only the outermost commit flushes.
"""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine, text

from alibi_sdk.context import SpanContext, begin_span, end_span, get_buffer
from alibi_sdk.plugins.sqlalchemy_plugin import create_sqlalchemy_plugin


def _span(mode: str = "record") -> SpanContext:
    return SpanContext(
        span_id="s-junnu",
        request_id="r-junnu",
        project_id="demo",
        mode=mode,  # type: ignore[arg-type]
    )


@pytest.fixture
def engine():
    eng = create_engine("sqlite:///:memory:")
    with eng.begin() as conn:
        conn.execute(text("CREATE TABLE orders (id INTEGER PRIMARY KEY, sku TEXT)"))
    return eng


@pytest.fixture
def plugin(engine):
    # fail_closed=False so tests can observe without a sandbox binding.
    return create_sqlalchemy_plugin(engine, fail_closed=False, tables=["orders"])


@pytest.mark.asyncio
async def test_junnu_rollback_discards_mutations(engine, plugin):
    tokens = begin_span(_span())
    try:
        with engine.connect() as conn:
            conn.execute(text("INSERT INTO orders (id, sku) VALUES (1, 'latte')"))
            conn.rollback()
        obs = await plugin.observe(_span())
        assert obs["mutations"] == []
        assert get_buffer() is not None
        assert get_buffer().mutations == []
    finally:
        end_span(tokens)


@pytest.mark.asyncio
async def test_junnu_commit_flushes_mutations(engine, plugin):
    tokens = begin_span(_span())
    try:
        with engine.connect() as conn:
            conn.execute(text("INSERT INTO orders (id, sku) VALUES (1, 'latte')"))
            # Still buffered — not visible until commit.
            assert get_buffer().mutations == []
            conn.commit()
        obs = await plugin.observe(_span())
        assert len(obs["mutations"]) == 1
        assert obs["mutations"][0]["op"] == "INSERT"
        assert obs["mutations"][0]["target"] == "orders"
    finally:
        end_span(tokens)


@pytest.mark.asyncio
async def test_engine_begin_commit_and_rollback(engine, plugin):
    tokens = begin_span(_span())
    try:
        with engine.begin() as conn:
            conn.execute(text("INSERT INTO orders (id, sku) VALUES (2, 'mocha')"))
        obs = await plugin.observe(_span())
        assert len(obs["mutations"]) == 1
        assert obs["mutations"][0]["after"]["sql"].upper().startswith("INSERT")
    finally:
        end_span(tokens)

    tokens = begin_span(_span())
    try:
        try:
            with engine.begin() as conn:
                conn.execute(text("INSERT INTO orders (id, sku) VALUES (3, 'tea')"))
                raise RuntimeError("junnu changed his mind")
        except RuntimeError:
            pass
        obs = await plugin.observe(_span())
        assert obs["mutations"] == []
    finally:
        end_span(tokens)


@pytest.mark.asyncio
async def test_savepoint_rollback_keeps_outer_until_commit(engine, plugin):
    """Nested rollback drops only post-SAVEPOINT events; root commit flushes rest."""
    tokens = begin_span(_span())
    try:
        with engine.begin() as conn:
            conn.execute(text("INSERT INTO orders (id, sku) VALUES (10, 'outer')"))
            nested = conn.begin_nested()
            conn.execute(text("INSERT INTO orders (id, sku) VALUES (11, 'nested')"))
            nested.rollback()
            conn.execute(text("INSERT INTO orders (id, sku) VALUES (12, 'after')"))
            # Nothing flushed until outermost commit (exiting begin()).
            assert get_buffer().mutations == []
        obs = await plugin.observe(_span())
        ops_targets = [(m["op"], m["target"]) for m in obs["mutations"]]
        assert ops_targets == [("INSERT", "orders"), ("INSERT", "orders")]
        sqls = [m["after"]["sql"] for m in obs["mutations"]]
        assert any("outer" in s for s in sqls)
        assert any("after" in s for s in sqls)
        assert not any("nested" in s for s in sqls)
    finally:
        end_span(tokens)


@pytest.mark.asyncio
async def test_savepoint_release_still_waits_for_root_commit(engine, plugin):
    tokens = begin_span(_span())
    try:
        with engine.connect() as conn:
            with conn.begin():
                conn.execute(text("INSERT INTO orders (id, sku) VALUES (20, 'a')"))
                with conn.begin_nested():
                    conn.execute(text("INSERT INTO orders (id, sku) VALUES (21, 'b')"))
                assert get_buffer().mutations == []
            # Root transaction committed via begin() context.
        obs = await plugin.observe(_span())
        assert len(obs["mutations"]) == 2
    finally:
        end_span(tokens)


@pytest.mark.asyncio
async def test_autocommit_records_immediately(plugin):
    """DBAPI autocommit isolation keeps immediate record behavior."""
    ac_engine = create_engine("sqlite:///:memory:", isolation_level="AUTOCOMMIT")
    with ac_engine.connect() as conn:
        conn.execute(text("CREATE TABLE orders (id INTEGER PRIMARY KEY, sku TEXT)"))
    # New plugin on the autocommit engine.
    ac_plugin = create_sqlalchemy_plugin(ac_engine, fail_closed=False, tables=["orders"])

    tokens = begin_span(_span())
    try:
        with ac_engine.connect() as conn:
            conn.execute(text("INSERT INTO orders (id, sku) VALUES (1, 'drip')"))
            # No durable commit event — already in the span buffer.
            assert len(get_buffer().mutations) == 1
        obs = await ac_plugin.observe(_span())
        assert obs["mutations"][0]["op"] == "INSERT"
    finally:
        end_span(tokens)


@pytest.mark.asyncio
async def test_select_reads_follow_same_commit_rules(engine, plugin):
    tokens = begin_span(_span())
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT id, sku FROM orders"))
            assert get_buffer().reads == []
            conn.commit()
        obs = await plugin.observe(_span())
        assert len(obs["reads"]) == 1
        assert obs["reads"][0]["op"] == "SELECT"
    finally:
        end_span(tokens)
