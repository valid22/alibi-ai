"""Redis plugin — DB index / key-prefix isolation + observation wrappers."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Any, Optional, Union

from ..context import SpanContext, get_buffer
from ..plugin import Plugin, SnapshotHandle, empty_observe
from ..sandbox import get_sandbox_binding

logger = logging.getLogger("alibi.plugin.redis")


class RedisPlugin(Plugin):
    name = "redis"

    def __init__(
        self,
        *,
        url: Optional[str] = None,
        prefix: str = "alibi:",
        db: int = 1,
    ) -> None:
        self.url = url
        self.prefix = prefix
        self.db = db
        self._clients: dict[str, Any] = {}

    def active_prefix(self) -> str:
        binding = get_sandbox_binding()
        if binding and binding.redis_prefix:
            return binding.redis_prefix
        return self.prefix

    def active_db(self) -> int:
        binding = get_sandbox_binding()
        if binding and binding.redis_db is not None:
            return binding.redis_db
        return self.db

    def active_url(self) -> str:
        binding = get_sandbox_binding()
        if binding and binding.redis_url:
            return binding.redis_url
        if not self.url:
            raise RuntimeError("REDIS_URL / url required for redis plugin")
        return self.url

    def _key(self, key: str) -> str:
        prefix = self.active_prefix()
        if key.startswith(prefix):
            return key
        return f"{prefix}{key}"

    async def connect(self) -> Any:
        url = self.active_url()
        db = self.active_db()
        cache_key = f"{url}#{db}"
        if cache_key in self._clients:
            return self._clients[cache_key]
        from redis import asyncio as aioredis

        client = aioredis.from_url(url, db=db, decode_responses=True)
        await client.ping()
        self._clients[cache_key] = client
        return client

    async def close(self) -> None:
        for client in self._clients.values():
            await client.aclose()
        self._clients.clear()

    async def get(self, key: str) -> Any:
        client = await self.connect()
        full = self._key(key)
        raw = await client.get(full)
        result = _decode(raw)
        buf = get_buffer()
        if buf is not None:
            buf.add_read(plugin=self.name, op="GET", target=key, result=result)
        return result

    async def set(
        self, key: str, value: Any, *, ex: Optional[int] = None
    ) -> bool:
        client = await self.connect()
        full = self._key(key)
        before = _decode(await client.get(full))
        encoded = _encode(value)
        ok = await client.set(full, encoded, ex=ex)
        buf = get_buffer()
        if buf is not None:
            buf.add_mutation(
                plugin=self.name,
                op="SET",
                target=key,
                before=before,
                after=value,
            )
        return bool(ok)

    async def delete(self, *keys: str) -> int:
        client = await self.connect()
        full_keys = [self._key(k) for k in keys]
        befores = {}
        for k, full in zip(keys, full_keys):
            befores[k] = _decode(await client.get(full))
        n = await client.delete(*full_keys)
        buf = get_buffer()
        if buf is not None:
            for k in keys:
                buf.add_mutation(
                    plugin=self.name,
                    op="DEL",
                    target=k,
                    before=befores.get(k),
                    after=None,
                )
        return int(n)

    async def hset(self, key: str, mapping: dict[str, Any]) -> int:
        client = await self.connect()
        full = self._key(key)
        before = await client.hgetall(full)
        encoded = {k: _encode(v) for k, v in mapping.items()}
        n = await client.hset(full, mapping=encoded)
        buf = get_buffer()
        if buf is not None:
            buf.add_mutation(
                plugin=self.name,
                op="HSET",
                target=key,
                before=before or None,
                after=mapping,
            )
        return int(n)

    async def hgetall(self, key: str) -> dict[str, Any]:
        client = await self.connect()
        full = self._key(key)
        raw = await client.hgetall(full)
        result = {k: _decode(v) for k, v in raw.items()}
        buf = get_buffer()
        if buf is not None:
            buf.add_read(plugin=self.name, op="HGETALL", target=key, result=result)
        return result

    async def snapshot(self, span: SpanContext) -> SnapshotHandle:
        client = await self.connect()
        prefix = self.active_prefix()
        db = self.active_db()
        keys: list[str] = []
        async for k in client.scan_iter(match=f"{prefix}*", count=200):
            keys.append(k)
        data: dict[str, Any] = {}
        for full in keys:
            short = full[len(prefix) :] if full.startswith(prefix) else full
            typ = await client.type(full)
            if typ == "string":
                data[short] = {"type": "string", "value": _decode(await client.get(full))}
            elif typ == "hash":
                raw = await client.hgetall(full)
                data[short] = {
                    "type": "hash",
                    "value": {k: _decode(v) for k, v in raw.items()},
                }
            else:
                data[short] = {"type": typ, "value": None}
        created = datetime.now(timezone.utc).isoformat()
        return SnapshotHandle(
            plugin=self.name,
            ref=f"redis://db{db}/{prefix}",
            created_at=created,
            data={"keys": data, "prefix": prefix, "db": db},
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
        client = await self.connect()
        prefix = self.active_prefix()
        # Flush current prefix
        to_delete: list[str] = []
        async for k in client.scan_iter(match=f"{prefix}*", count=200):
            to_delete.append(k)
        if to_delete:
            await client.delete(*to_delete)
        keys = (handle.data or {}).get("keys") or {}
        for short, entry in keys.items():
            full = self._key(short)
            typ = entry.get("type", "string")
            value = entry.get("value")
            if typ == "string":
                await client.set(full, _encode(value))
            elif typ == "hash" and isinstance(value, dict):
                if value:
                    await client.hset(
                        full, mapping={k: _encode(v) for k, v in value.items()}
                    )


def create_redis_plugin(
    *,
    url: Optional[str] = None,
    prefix: str = "alibi:",
    db: int = 1,
) -> RedisPlugin:
    return RedisPlugin(url=url, prefix=prefix, db=db)


def _encode(value: Any) -> str:
    if isinstance(value, str):
        return value
    return json.dumps(value, default=str)


def _decode(raw: Union[str, None]) -> Any:
    if raw is None:
        return None
    try:
        return json.loads(raw)
    except (TypeError, json.JSONDecodeError):
        return raw
