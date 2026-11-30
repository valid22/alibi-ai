"""PostgreSQL plugin — sandbox schema isolation + query observation.

Apps use ``plugin.execute`` / ``plugin.fetch`` (or the returned pool wrappers)
so mutations and in-span reads land in the observation buffer.
"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone
from typing import Any, Optional, Sequence

from ..context import SpanContext, get_buffer
from ..plugin import Plugin, SnapshotHandle, empty_observe
from ..sandbox import connection_pin_key, get_sandbox_binding

logger = logging.getLogger("alibi.plugin.sql")

_MUTATION_RE = re.compile(
    r"^\s*(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP|REPLACE)\b",
    re.IGNORECASE,
)


class PostgresPlugin(Plugin):
    name = "postgres"

    def __init__(
        self,
        *,
        connection_string: Optional[str] = None,
        schema: str = "alibi_sandbox",
        tables: Optional[Sequence[str]] = None,
    ) -> None:
        self.connection_string = connection_string
        self.schema = schema
        self.tables = list(tables) if tables else ["orders", "payments", "menu_items"]
        self._pools: dict[str, Any] = {}

    def active_schema(self) -> str:
        binding = get_sandbox_binding()
        if binding and binding.sql_schema:
            return binding.sql_schema
        return self.schema

    def active_connection_string(self) -> str:
        binding = get_sandbox_binding()
        if binding and binding.sql_connection_string:
            return binding.sql_connection_string
        if not self.connection_string:
            raise RuntimeError(
                "DATABASE_URL / connection_string required for postgres plugin"
            )
        return self.connection_string

    async def connect(self) -> Any:
        dsn = self.active_connection_string()
        # Pin pool cache by DSN + schema/database so warm-pool slots never share.
        cache_key = connection_pin_key(get_sandbox_binding(), kind="sql")
        if cache_key == "sql:unbound":
            cache_key = f"sql:{dsn}#{self.active_schema()}"
        else:
            cache_key = f"{cache_key}#{dsn}"
        if cache_key in self._pools:
            return self._pools[cache_key]
        import asyncpg

        pool = await asyncpg.create_pool(dsn, min_size=1, max_size=5)
        self._pools[cache_key] = pool
        await self.ensure_schema(pool=pool, schema=self.active_schema())
        return pool

    async def close(self) -> None:
        for pool in self._pools.values():
            await pool.close()
        self._pools.clear()

    async def ensure_schema(
        self, *, pool: Any = None, schema: Optional[str] = None
    ) -> None:
        pool = pool or await self.connect()
        schema = schema or self.active_schema()
        async with pool.acquire() as conn:
            await conn.execute(f'CREATE SCHEMA IF NOT EXISTS "{schema}"')
            await conn.execute(
                f"""
                CREATE TABLE IF NOT EXISTS "{schema}".menu_items (
                  id TEXT PRIMARY KEY,
                  name TEXT NOT NULL,
                  price_cents INT NOT NULL
                )
                """
            )
            await conn.execute(
                f"""
                CREATE TABLE IF NOT EXISTS "{schema}".orders (
                  id TEXT PRIMARY KEY,
                  drink_id TEXT NOT NULL,
                  qty INT NOT NULL,
                  status TEXT NOT NULL,
                  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """
            )
            await conn.execute(
                f"""
                CREATE TABLE IF NOT EXISTS "{schema}".payments (
                  id TEXT PRIMARY KEY,
                  order_id TEXT NOT NULL REFERENCES "{schema}".orders(id),
                  amount_cents INT NOT NULL,
                  status TEXT NOT NULL,
                  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """
            )

    def _qualify(self, sql: str) -> str:
        """Rewrite bare table names to schema-qualified forms for demo tables."""
        schema = self.active_schema()
        out = sql
        for table in self.tables:
            # Avoid double-qualifying
            out = re.sub(
                rf'(?<![".\w]){table}(?!["\w])',
                f'"{schema}".{table}',
                out,
                flags=re.IGNORECASE,
            )
        return out

    def _is_mutation(self, sql: str) -> bool:
        return bool(_MUTATION_RE.match(sql))

    def _target_from_sql(self, sql: str) -> str:
        m = re.search(
            r"\b(?:INTO|UPDATE|FROM|TABLE)\s+\"?(?:\w+\"?\.)?\"?(\w+)\"?",
            sql,
            re.IGNORECASE,
        )
        return m.group(1) if m else "unknown"

    async def execute(self, sql: str, *args: Any) -> str:
        """Run a statement and record mutation observation when in a span."""
        pool = await self.connect()
        q = self._qualify(sql)
        async with pool.acquire() as conn:
            before = None
            target = self._target_from_sql(sql)
            if self._is_mutation(sql) and target in self.tables:
                before = await self._row_snapshot(conn, target, args)
            status = await conn.execute(q, *args)
            after = None
            if self._is_mutation(sql) and target in self.tables:
                after = await self._row_snapshot(conn, target, args)
            buf = get_buffer()
            if buf is not None and self._is_mutation(sql):
                op = sql.strip().split(None, 1)[0].upper()
                buf.add_mutation(
                    plugin=self.name,
                    op=op,
                    target=target,
                    before=before,
                    after=after if after is not None else {"status": status},
                )
            return status

    async def fetch(self, sql: str, *args: Any) -> list[dict[str, Any]]:
        pool = await self.connect()
        q = self._qualify(sql)
        async with pool.acquire() as conn:
            rows = await conn.fetch(q, *args)
        result = [dict(r) for r in rows]
        # Normalize non-JSON-native types
        result = [_jsonable(r) for r in result]
        buf = get_buffer()
        if buf is not None:
            buf.add_read(
                plugin=self.name,
                op="SELECT",
                target=self._target_from_sql(sql),
                result=result,
            )
        return result

    async def fetchrow(self, sql: str, *args: Any) -> Optional[dict[str, Any]]:
        rows = await self.fetch(sql, *args)
        return rows[0] if rows else None

    async def _row_snapshot(
        self, conn: Any, table: str, args: tuple[Any, ...]
    ) -> Any:
        """Best-effort: if first arg looks like a primary key id, fetch that row."""
        if not args:
            return None
        pk = args[0]
        if not isinstance(pk, str):
            return None
        schema = self.active_schema()
        try:
            row = await conn.fetchrow(
                f'SELECT * FROM "{schema}".{table} WHERE id = $1', pk
            )
            return _jsonable(dict(row)) if row else None
        except Exception:
            return None

    async def snapshot(self, span: SpanContext) -> SnapshotHandle:
        pool = await self.connect()
        schema = self.active_schema()
        data: dict[str, list[dict[str, Any]]] = {}
        async with pool.acquire() as conn:
            for table in self.tables:
                try:
                    rows = await conn.fetch(
                        f'SELECT * FROM "{schema}".{table} ORDER BY id'
                    )
                    data[table] = [_jsonable(dict(r)) for r in rows]
                except Exception as exc:
                    logger.warning("snapshot table %s failed: %s", table, exc)
                    data[table] = []
        created = datetime.now(timezone.utc).isoformat()
        ref = f"postgres://{schema}/inline"
        return SnapshotHandle(
            plugin=self.name,
            ref=ref,
            created_at=created,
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
        pool = await self.connect()
        schema = self.active_schema()
        await self.ensure_schema(pool=pool, schema=schema)
        tables = (handle.data or {}).get("tables") or {}
        async with pool.acquire() as conn:
            async with conn.transaction():
                # Child tables first
                for table in ("payments", "orders", "menu_items"):
                    await conn.execute(
                        f'TRUNCATE TABLE "{schema}".{table} CASCADE'
                    )
                for table in ("menu_items", "orders", "payments"):
                    rows = tables.get(table) or []
                    for row in rows:
                        cols = list(row.keys())
                        placeholders = ", ".join(f"${i+1}" for i in range(len(cols)))
                        col_list = ", ".join(f'"{c}"' for c in cols)
                        await conn.execute(
                            f'INSERT INTO "{schema}".{table} ({col_list}) '
                            f"VALUES ({placeholders})",
                            *[row[c] for c in cols],
                        )


def create_postgres_plugin(
    *,
    connection_string: Optional[str] = None,
    schema: str = "alibi_sandbox",
    tables: Optional[Sequence[str]] = None,
) -> PostgresPlugin:
    return PostgresPlugin(
        connection_string=connection_string, schema=schema, tables=tables
    )


def _jsonable(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {k: _jsonable(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_jsonable(v) for v in obj]
    if isinstance(obj, datetime):
        return obj.isoformat()
    try:
        json.dumps(obj)
        return obj
    except TypeError:
        return str(obj)
