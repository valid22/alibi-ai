"""SQLAlchemy plugin path — event listeners for mutations + in-span reads.

Install::

    from alibi_sdk.plugins import create_sqlalchemy_plugin
    plugin = create_sqlalchemy_plugin(engine)
    alibi.init(project="demo", plugins=[plugin])

Listeners honor the active sandbox binding (schema / search_path pin).

**Commit awareness:** while a real SQLAlchemy transaction is open, mutation/read
events are buffered per connection. They flush into the Alibi span buffer on the
**outermost** ``commit`` (the one that persists) and are discarded on ``rollback``.
Nested transactions / SAVEPOINTs do not flush: a nested rollback drops only events
recorded after that SAVEPOINT; a nested release keeps them pending until the root
commit. Outside a transaction (DBAPI autocommit isolation), events record
immediately — the previous behavior.
"""

from __future__ import annotations

import logging
import re
import weakref
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Literal, Optional, Sequence

from ..context import ObservationBuffer, SpanContext, get_buffer
from ..plugin import Plugin, SnapshotHandle, empty_observe
from ..redaction import redact_sql
from ..sandbox import get_sandbox_binding, require_pinned_binding

logger = logging.getLogger("alibi.plugin.sqlalchemy")

_MUTATION_RE = re.compile(
    r"^\s*(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP|REPLACE)\b",
    re.IGNORECASE,
)

PendingKind = Literal["mutation", "read"]


@dataclass
class _PendingEvent:
    kind: PendingKind
    buffer: ObservationBuffer
    payload: dict[str, Any]


@dataclass
class _PendingTxn:
    """Per-connection pending observation stack for the open root transaction."""

    events: list[_PendingEvent] = field(default_factory=list)
    # Indices into ``events`` at each SAVEPOINT; pop on release/rollback_savepoint.
    savepoint_marks: list[int] = field(default_factory=list)


class SQLAlchemyPlugin(Plugin):
    name = "postgres"

    def __init__(
        self,
        engine: Any = None,
        *,
        schema: str = "alibi_sandbox",
        tables: Optional[Sequence[str]] = None,
        fail_closed: bool = True,
    ) -> None:
        self.engine = engine
        self.schema = schema
        self.tables = list(tables) if tables else ["orders", "payments", "menu_items"]
        self.fail_closed = fail_closed
        self._listening = False
        # Connection → pending txn events (weak keys so pooled wrappers can GC).
        self._pending: weakref.WeakKeyDictionary[Any, _PendingTxn] = (
            weakref.WeakKeyDictionary()
        )
        if engine is not None:
            self.attach(engine)

    def active_schema(self) -> str:
        binding = get_sandbox_binding()
        if binding and binding.sql_schema:
            return binding.sql_schema
        return self.schema

    def attach(self, engine: Any) -> None:
        """Register SQLAlchemy event listeners on the engine."""
        self.engine = engine
        if self._listening:
            return
        try:
            from sqlalchemy import event
        except ImportError as exc:  # pragma: no cover
            raise RuntimeError(
                "sqlalchemy extra required: pip install alibi-sdk[sqlalchemy]"
            ) from exc

        @event.listens_for(engine, "before_cursor_execute")
        def _before(conn, cursor, statement, parameters, context, executemany):  # noqa: ANN001
            binding = get_sandbox_binding()
            if self.fail_closed:
                try:
                    require_pinned_binding()
                except RuntimeError:
                    # Allow non-alibi traffic; pin only when span is active
                    from ..context import get_span

                    if get_span() is not None:
                        raise
            schema = self.active_schema()
            if binding and schema:
                try:
                    cursor.execute(f'SET search_path TO "{schema}", public')
                except Exception:
                    logger.debug("search_path pin skipped", exc_info=True)
            context._alibi_sql = statement
            context._alibi_params = parameters

        @event.listens_for(engine, "after_cursor_execute")
        def _after(conn, cursor, statement, parameters, context, executemany):  # noqa: ANN001
            buf = get_buffer()
            if buf is None:
                return
            sql = statement or getattr(context, "_alibi_sql", "") or ""
            safe_sql = redact_sql(sql)
            target = _target_from_sql(sql)
            if _MUTATION_RE.match(sql):
                event = _PendingEvent(
                    kind="mutation",
                    buffer=buf,
                    payload={
                        "plugin": self.name,
                        "op": sql.strip().split(None, 1)[0].upper(),
                        "target": target,
                        "before": None,
                        "after": {
                            "sql": safe_sql,
                            "rowcount": getattr(cursor, "rowcount", None),
                        },
                    },
                )
            elif re.match(r"^\s*SELECT\b", sql, re.IGNORECASE):
                event = _PendingEvent(
                    kind="read",
                    buffer=buf,
                    payload={
                        "plugin": self.name,
                        "op": "SELECT",
                        "target": target,
                        "result": {"sql": safe_sql},
                    },
                )
            else:
                return

            if _should_record_immediately(conn):
                _flush_event(event)
            else:
                pending = self._pending.setdefault(conn, _PendingTxn())
                pending.events.append(event)

        @event.listens_for(engine, "begin")
        def _begin(conn):  # noqa: ANN001
            # New root transaction — drop any orphaned pending from a prior cycle.
            self._pending[conn] = _PendingTxn()

        @event.listens_for(engine, "commit")
        def _commit(conn):  # noqa: ANN001
            pending = self._pending.pop(conn, None)
            if pending is None:
                return
            for item in pending.events:
                _flush_event(item)

        @event.listens_for(engine, "rollback")
        def _rollback(conn):  # noqa: ANN001
            self._pending.pop(conn, None)

        @event.listens_for(engine, "savepoint")
        def _savepoint(conn, name):  # noqa: ANN001, ARG001
            pending = self._pending.setdefault(conn, _PendingTxn())
            pending.savepoint_marks.append(len(pending.events))

        @event.listens_for(engine, "rollback_savepoint")
        def _rollback_savepoint(conn, name, context):  # noqa: ANN001, ARG001
            pending = self._pending.get(conn)
            if pending is None or not pending.savepoint_marks:
                return
            mark = pending.savepoint_marks.pop()
            del pending.events[mark:]

        @event.listens_for(engine, "release_savepoint")
        def _release_savepoint(conn, name, context):  # noqa: ANN001, ARG001
            pending = self._pending.get(conn)
            if pending is None or not pending.savepoint_marks:
                return
            # Nested commit: keep events; only the outermost commit flushes.
            pending.savepoint_marks.pop()

        self._listening = True

    async def snapshot(self, span: SpanContext) -> SnapshotHandle:
        if self.engine is None:
            return SnapshotHandle(
                plugin=self.name,
                ref="sqlalchemy://unbound",
                created_at=datetime.now(timezone.utc).isoformat(),
                data={"tables": {}, "schema": self.active_schema()},
            )
        schema = self.active_schema()
        data: dict[str, list[dict[str, Any]]] = {}
        from sqlalchemy import text

        with self.engine.connect() as conn:
            conn.execute(text(f'SET search_path TO "{schema}", public'))
            for table in self.tables:
                try:
                    rows = conn.execute(
                        text(f'SELECT * FROM "{schema}".{table} ORDER BY id')
                    )
                    data[table] = [dict(r._mapping) for r in rows]
                except Exception as exc:
                    logger.warning("sqlalchemy snapshot %s failed: %s", table, exc)
                    data[table] = []
        return SnapshotHandle(
            plugin=self.name,
            ref=f"sqlalchemy://{schema}",
            created_at=datetime.now(timezone.utc).isoformat(),
            data={"tables": data, "schema": schema},
        )

    async def observe(self, span: SpanContext) -> dict[str, Any]:
        buf = get_buffer()
        if buf is None:
            return empty_observe()
        return {
            "mutations": [m for m in buf.mutations if m.get("plugin") == self.name],
            "reads": [r for r in buf.reads if r.get("plugin") == self.name],
        }

    async def restore(self, span: SpanContext, handle: SnapshotHandle) -> None:
        if self.engine is None:
            return
        schema = self.active_schema()
        tables = (handle.data or {}).get("tables") or {}
        from sqlalchemy import text

        with self.engine.begin() as conn:
            conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{schema}"'))
            for table in ("payments", "orders", "menu_items"):
                try:
                    conn.execute(text(f'TRUNCATE TABLE "{schema}".{table} CASCADE'))
                except Exception:
                    pass
            for table in ("menu_items", "orders", "payments"):
                for row in tables.get(table) or []:
                    cols = list(row.keys())
                    col_list = ", ".join(f'"{c}"' for c in cols)
                    placeholders = ", ".join(f":{c}" for c in cols)
                    conn.execute(
                        text(
                            f'INSERT INTO "{schema}".{table} ({col_list}) '
                            f"VALUES ({placeholders})"
                        ),
                        row,
                    )


def create_sqlalchemy_plugin(
    engine: Any = None,
    *,
    schema: str = "alibi_sandbox",
    tables: Optional[Sequence[str]] = None,
    fail_closed: bool = True,
) -> SQLAlchemyPlugin:
    return SQLAlchemyPlugin(
        engine, schema=schema, tables=tables, fail_closed=fail_closed
    )


def _target_from_sql(sql: str) -> str:
    m = re.search(
        r"\b(?:INTO|UPDATE|FROM|TABLE)\s+\"?(?:\w+\"?\.)?\"?(\w+)\"?",
        sql,
        re.IGNORECASE,
    )
    return m.group(1) if m else "unknown"


def _flush_event(event: _PendingEvent) -> None:
    if event.kind == "mutation":
        event.buffer.add_mutation(**event.payload)
    else:
        event.buffer.add_read(**event.payload)


def _should_record_immediately(conn: Any) -> bool:
    """True when there is no durable txn boundary to wait on (autocommit / no txn)."""
    if _is_autocommit_isolation(conn):
        return True
    try:
        return not conn.in_transaction()
    except Exception:  # pragma: no cover
        return True


def _is_autocommit_isolation(conn: Any) -> bool:
    """Mirror SQLAlchemy's Connection._is_autocommit_isolation using public hooks."""
    try:
        opt_iso = conn.get_execution_options().get("isolation_level")
    except Exception:  # pragma: no cover
        opt_iso = None
    if opt_iso == "AUTOCOMMIT":
        return True
    if opt_iso is None:
        try:
            return (
                getattr(conn.engine.dialect, "_on_connect_isolation_level", None)
                == "AUTOCOMMIT"
            )
        except Exception:  # pragma: no cover
            return False
    return False
