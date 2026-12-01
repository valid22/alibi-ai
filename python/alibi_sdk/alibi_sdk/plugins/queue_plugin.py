"""Generic queue plugin (SQS / Rabbit / Redis-list style).

In-memory FIFO by default. Observe enqueue/dequeue/peek; snapshot/restore
the queue body under a sandbox-aware name prefix.

Install::

    from alibi_sdk.plugins import create_queue_plugin
    q = create_queue_plugin(queue_name="orders", prefix="alibi:")
"""

from __future__ import annotations

import copy
import logging
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from ..context import SpanContext, get_buffer
from ..plugin import Plugin, SnapshotHandle, empty_observe
from ..sandbox import connection_pin_key, get_sandbox_binding

logger = logging.getLogger("alibi.plugin.queue")


class _InMemoryQueueStore:
    """Named FIFOs: queue → list of messages."""

    def __init__(self) -> None:
        self.queues: dict[str, list[Any]] = {}

    def enqueue(self, name: str, message: Any) -> int:
        q = self.queues.setdefault(name, [])
        q.append(copy.deepcopy(message))
        return len(q) - 1

    def dequeue(self, name: str) -> Any:
        q = self.queues.get(name) or []
        if not q:
            return None
        return q.pop(0)

    def peek(self, name: str, *, limit: int = 10) -> list[Any]:
        q = self.queues.get(name) or []
        return copy.deepcopy(q[:limit])

    def depth(self, name: str) -> int:
        return len(self.queues.get(name) or [])

    def snapshot_prefix(self, prefix: str) -> dict[str, list[Any]]:
        out: dict[str, list[Any]] = {}
        for name, messages in self.queues.items():
            if name.startswith(prefix):
                short = name[len(prefix) :] if name.startswith(prefix) else name
                out[short] = copy.deepcopy(messages)
        return out

    def restore_prefix(self, prefix: str, queues: dict[str, list[Any]]) -> None:
        for name in list(self.queues):
            if name.startswith(prefix):
                del self.queues[name]
        for short, messages in (queues or {}).items():
            full = f"{prefix}{short}" if not short.startswith(prefix) else short
            self.queues[full] = copy.deepcopy(messages)


_DEFAULT_STORE = _InMemoryQueueStore()


class QueuePlugin(Plugin):
    name = "queue"

    def __init__(
        self,
        *,
        queue_name: str = "default",
        prefix: str = "alibi:",
        store: Optional[_InMemoryQueueStore] = None,
        client_factory: Optional[Callable[[], Any]] = None,
    ) -> None:
        self.queue_name = queue_name
        self.prefix = prefix
        self._store = store or _DEFAULT_STORE
        self._client_factory = client_factory
        self._clients: dict[str, Any] = {}

    def active_prefix(self) -> str:
        binding = get_sandbox_binding()
        extras = (binding.extras if binding else None) or {}
        prefix = extras.get("queue_prefix") or extras.get("queuePrefix")
        if isinstance(prefix, str) and prefix:
            return prefix
        return self.prefix

    def _name(self, queue_name: Optional[str] = None) -> str:
        short = queue_name or self.queue_name
        prefix = self.active_prefix()
        if short.startswith(prefix):
            return short
        return f"{prefix}{short}"

    async def connect(self) -> Any:
        if self._client_factory is None:
            return self._store
        pin = connection_pin_key(get_sandbox_binding(), kind="queue")
        if pin in self._clients:
            return self._clients[pin]
        client = self._client_factory()
        self._clients[pin] = client
        return client

    async def close(self) -> None:
        self._clients.clear()

    async def enqueue(
        self, message: Any, *, queue_name: Optional[str] = None
    ) -> int:
        full = self._name(queue_name)
        idx = self._store.enqueue(full, message)
        buf = get_buffer()
        if buf is not None:
            buf.add_mutation(
                plugin=self.name,
                op="ENQUEUE",
                target=queue_name or self.queue_name,
                before=None,
                after={"index": idx, "message": message},
            )
        return idx

    async def dequeue(self, *, queue_name: Optional[str] = None) -> Any:
        full = self._name(queue_name)
        before_depth = self._store.depth(full)
        message = self._store.dequeue(full)
        buf = get_buffer()
        if buf is not None:
            buf.add_mutation(
                plugin=self.name,
                op="DEQUEUE",
                target=queue_name or self.queue_name,
                before={"depth": before_depth},
                after={"message": message},
            )
        return message

    async def peek(
        self, *, queue_name: Optional[str] = None, limit: int = 10
    ) -> list[Any]:
        full = self._name(queue_name)
        messages = self._store.peek(full, limit=limit)
        buf = get_buffer()
        if buf is not None:
            buf.add_read(
                plugin=self.name,
                op="PEEK",
                target=queue_name or self.queue_name,
                result=messages,
            )
        return messages

    async def depth(self, *, queue_name: Optional[str] = None) -> int:
        full = self._name(queue_name)
        n = self._store.depth(full)
        buf = get_buffer()
        if buf is not None:
            buf.add_read(
                plugin=self.name,
                op="DEPTH",
                target=queue_name or self.queue_name,
                result=n,
            )
        return n

    async def snapshot(self, span: SpanContext) -> SnapshotHandle:
        prefix = self.active_prefix()
        queues = self._store.snapshot_prefix(prefix)
        return SnapshotHandle(
            plugin=self.name,
            ref=f"queue://{prefix}",
            created_at=datetime.now(timezone.utc).isoformat(),
            data={"queues": queues, "prefix": prefix},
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
        queues = (handle.data or {}).get("queues") or {}
        self._store.restore_prefix(prefix, queues)


def create_queue_plugin(
    *,
    queue_name: str = "default",
    prefix: str = "alibi:",
    store: Optional[_InMemoryQueueStore] = None,
    client_factory: Optional[Callable[[], Any]] = None,
) -> QueuePlugin:
    return QueuePlugin(
        queue_name=queue_name,
        prefix=prefix,
        store=store,
        client_factory=client_factory,
    )
