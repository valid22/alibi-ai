"""S3 / object-store plugin — bucket+prefix isolation + put/get/delete observation.

Default backend is an in-memory object map (tests + demos without AWS).
Pass ``client_factory`` (e.g. boto3 client) when wiring a real bucket.

Install::

    from alibi_sdk.plugins import create_s3_plugin
    s3 = create_s3_plugin(bucket="alibi-sandbox", prefix="demo/")
"""

from __future__ import annotations

import copy
import logging
from datetime import datetime, timezone
from typing import Any, Callable, Optional, Union

from ..context import SpanContext, get_buffer
from ..plugin import Plugin, SnapshotHandle, empty_observe
from ..sandbox import connection_pin_key, get_sandbox_binding

logger = logging.getLogger("alibi.plugin.s3")


class _InMemoryS3:
    """Process-local object store: full key → {body, content_type, metadata}."""

    def __init__(self) -> None:
        self.objects: dict[str, dict[str, Any]] = {}

    def put(
        self,
        key: str,
        body: Any,
        *,
        content_type: str = "application/octet-stream",
        metadata: Optional[dict[str, str]] = None,
    ) -> dict[str, Any]:
        entry = {
            "body": copy.deepcopy(body),
            "content_type": content_type,
            "metadata": dict(metadata or {}),
        }
        self.objects[key] = entry
        return entry

    def get(self, key: str) -> Optional[dict[str, Any]]:
        entry = self.objects.get(key)
        return copy.deepcopy(entry) if entry is not None else None

    def delete(self, key: str) -> bool:
        if key in self.objects:
            del self.objects[key]
            return True
        return False

    def list_keys(self, prefix: str) -> list[str]:
        return sorted(k for k in self.objects if k.startswith(prefix))

    def snapshot_prefix(self, prefix: str) -> dict[str, dict[str, Any]]:
        return {
            k[len(prefix) :] if k.startswith(prefix) else k: copy.deepcopy(v)
            for k, v in self.objects.items()
            if k.startswith(prefix)
        }

    def restore_prefix(self, prefix: str, objects: dict[str, dict[str, Any]]) -> None:
        for key in list(self.objects):
            if key.startswith(prefix):
                del self.objects[key]
        for short, entry in (objects or {}).items():
            full = f"{prefix}{short}" if not short.startswith(prefix) else short
            self.objects[full] = {
                "body": copy.deepcopy(entry.get("body")),
                "content_type": entry.get("content_type", "application/octet-stream"),
                "metadata": dict(entry.get("metadata") or {}),
            }


_DEFAULT_STORE = _InMemoryS3()


class S3Plugin(Plugin):
    name = "s3"

    def __init__(
        self,
        *,
        bucket: str = "alibi",
        prefix: str = "alibi/",
        endpoint_url: Optional[str] = None,
        store: Optional[_InMemoryS3] = None,
        client_factory: Optional[Callable[[], Any]] = None,
    ) -> None:
        self.bucket = bucket
        self.prefix = prefix
        self.endpoint_url = endpoint_url
        self._store = store or _DEFAULT_STORE
        self._client_factory = client_factory
        self._clients: dict[str, Any] = {}

    def active_prefix(self) -> str:
        binding = get_sandbox_binding()
        extras = (binding.extras if binding else None) or {}
        prefix = extras.get("s3_prefix") or extras.get("s3Prefix")
        if isinstance(prefix, str) and prefix:
            return prefix
        return self.prefix

    def active_bucket(self) -> str:
        binding = get_sandbox_binding()
        extras = (binding.extras if binding else None) or {}
        bucket = extras.get("s3_bucket") or extras.get("s3Bucket")
        if isinstance(bucket, str) and bucket:
            return bucket
        return self.bucket

    def _key(self, key: str) -> str:
        prefix = self.active_prefix()
        if key.startswith(prefix):
            return key
        return f"{prefix}{key}"

    async def connect(self) -> Any:
        if self._client_factory is None:
            return self._store
        pin = connection_pin_key(get_sandbox_binding(), kind="s3")
        if pin in self._clients:
            return self._clients[pin]
        client = self._client_factory()
        self._clients[pin] = client
        return client

    async def close(self) -> None:
        self._clients.clear()

    async def put(
        self,
        key: str,
        body: Any,
        *,
        content_type: str = "application/octet-stream",
        metadata: Optional[dict[str, str]] = None,
    ) -> dict[str, Any]:
        full = self._key(key)
        before = self._store.get(full)
        entry = self._store.put(
            full, body, content_type=content_type, metadata=metadata
        )
        buf = get_buffer()
        if buf is not None:
            buf.add_mutation(
                plugin=self.name,
                op="PUT",
                target=key,
                before=before,
                after={
                    "body": body,
                    "content_type": content_type,
                    "metadata": metadata or {},
                    "bucket": self.active_bucket(),
                },
            )
        return entry

    async def get(self, key: str) -> Optional[dict[str, Any]]:
        full = self._key(key)
        entry = self._store.get(full)
        buf = get_buffer()
        if buf is not None:
            buf.add_read(plugin=self.name, op="GET", target=key, result=entry)
        return entry

    async def delete(self, key: str) -> bool:
        full = self._key(key)
        before = self._store.get(full)
        ok = self._store.delete(full)
        buf = get_buffer()
        if buf is not None:
            buf.add_mutation(
                plugin=self.name,
                op="DELETE",
                target=key,
                before=before,
                after=None,
            )
        return ok

    async def list_objects(self, *, prefix: str = "") -> list[str]:
        full_prefix = self._key(prefix) if prefix else self.active_prefix()
        keys = self._store.list_keys(full_prefix)
        short_prefix = self.active_prefix()
        shorts = [
            k[len(short_prefix) :] if k.startswith(short_prefix) else k for k in keys
        ]
        buf = get_buffer()
        if buf is not None:
            buf.add_read(
                plugin=self.name,
                op="LIST",
                target=prefix or "/",
                result=shorts,
            )
        return shorts

    async def snapshot(self, span: SpanContext) -> SnapshotHandle:
        prefix = self.active_prefix()
        objects = self._store.snapshot_prefix(prefix)
        return SnapshotHandle(
            plugin=self.name,
            ref=f"s3://{self.active_bucket()}/{prefix}",
            created_at=datetime.now(timezone.utc).isoformat(),
            data={
                "objects": objects,
                "prefix": prefix,
                "bucket": self.active_bucket(),
                "endpoint": self.endpoint_url,
            },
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
        prefix = self.active_prefix()
        objects = (handle.data or {}).get("objects") or {}
        self._store.restore_prefix(prefix, objects)


def create_s3_plugin(
    *,
    bucket: str = "alibi",
    prefix: str = "alibi/",
    endpoint_url: Optional[str] = None,
    store: Optional[_InMemoryS3] = None,
    client_factory: Optional[Callable[[], Any]] = None,
) -> S3Plugin:
    return S3Plugin(
        bucket=bucket,
        prefix=prefix,
        endpoint_url=endpoint_url,
        store=store,
        client_factory=client_factory,
    )
