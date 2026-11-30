"""SQLAlchemy plugin path — event listeners for mutations + in-span reads.

Install::

    from alibi_sdk.plugins import create_sqlalchemy_plugin
    plugin = create_sqlalchemy_plugin(engine)
    alibi.init(project="demo", plugins=[plugin])

Listeners honor the active sandbox binding (schema / search_path pin).
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from typing import Any, Optional, Sequence

from ..context import SpanContext, get_buffer
from ..plugin import Plugin, SnapshotHandle, empty_observe
from ..redaction import redact_sql
from ..sandbox import get_sandbox_binding, require_pinned_binding

logger = logging.getLogger("alibi.plugin.sqlalchemy")

_MUTATION_RE = re.compile(
    r"^\s*(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP|REPLACE)\b",
    re.IGNORECASE,
)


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
                buf.add_mutation(
                    plugin=self.name,
                    op=sql.strip().split(None, 1)[0].upper(),
                    target=target,
                    before=None,
                    after={"sql": safe_sql, "rowcount": getattr(cursor, "rowcount", None)},
                )
            elif re.match(r"^\s*SELECT\b", sql, re.IGNORECASE):
                buf.add_read(
                    plugin=self.name,
                    op="SELECT",
                    target=target,
                    result={"sql": safe_sql},
                )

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
