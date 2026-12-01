"""Kafka plugin — topic/prefix isolation + produce/consume observation.

Default backend is an in-memory topic store (tests + demos without a broker).
Pass ``client_factory`` to wire a real producer/consumer later.

Install::

    from alibi_sdk.plugins import create_kafka_plugin
    kafka = create_kafka_plugin(bootstrap_servers="localhost:9092", topic_prefix="alibi.")
"""

from __future__ import annotations

import copy
import logging
from datetime import datetime, timezone
from typing import Any, Callable, Optional

from ..context import SpanContext, get_buffer
from ..plugin import Plugin, SnapshotHandle, empty_observe
from ..sandbox import connection_pin_key, get_sandbox_binding

logger = logging.getLogger("alibi.plugin.kafka")


class _InMemoryKafka:
    """Process-local topic log: topic → list of {offset, key, value, headers}."""

    def __init__(self) -> None:
        self.topics: dict[str, list[dict[str, Any]]] = {}

    def produce(
        self,
        topic: str,
        value: Any,
        *,
        key: Any = None,
        headers: Optional[dict[str, str]] = None,
    ) -> dict[str, Any]:
        log = self.topics.setdefault(topic, [])
        entry = {
            "offset": len(log),
            "key": key,
            "value": copy.deepcopy(value),
            "headers": dict(headers or {}),
        }
        log.append(entry)
        return entry

    def consume(
        self,
        topic: str,
        *,
        from_offset: int = 0,
        max_messages: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        log = self.topics.get(topic, [])
        batch = log[from_offset:]
        if max_messages is not None:
            batch = batch[:max_messages]
        return copy.deepcopy(batch)

    def snapshot_topics(self, prefix: str) -> dict[str, list[dict[str, Any]]]:
        out: dict[str, list[dict[str, Any]]] = {}
        for topic, messages in self.topics.items():
            if topic.startswith(prefix):
                short = topic[len(prefix) :] if topic.startswith(prefix) else topic
                out[short] = copy.deepcopy(messages)
        return out

    def restore_topics(self, prefix: str, topics: dict[str, list[dict[str, Any]]]) -> None:
        to_drop = [t for t in self.topics if t.startswith(prefix)]
        for t in to_drop:
            del self.topics[t]
        for short, messages in (topics or {}).items():
            full = f"{prefix}{short}" if not short.startswith(prefix) else short
            restored: list[dict[str, Any]] = []
            for i, msg in enumerate(messages):
                restored.append(
                    {
                        "offset": i,
                        "key": msg.get("key"),
                        "value": copy.deepcopy(msg.get("value")),
                        "headers": dict(msg.get("headers") or {}),
                    }
                )
            self.topics[full] = restored


# Shared default store so snapshot/restore round-trips within a process.
_DEFAULT_STORE = _InMemoryKafka()


class KafkaPlugin(Plugin):
    name = "kafka"

    def __init__(
        self,
        *,
        bootstrap_servers: Optional[str] = None,
        topic_prefix: str = "alibi.",
        store: Optional[_InMemoryKafka] = None,
        client_factory: Optional[Callable[[], Any]] = None,
    ) -> None:
        self.bootstrap_servers = bootstrap_servers
        self.topic_prefix = topic_prefix
        self._store = store or _DEFAULT_STORE
        self._client_factory = client_factory
        self._clients: dict[str, Any] = {}

    def active_prefix(self) -> str:
        binding = get_sandbox_binding()
        extras = (binding.extras if binding else None) or {}
        prefix = extras.get("kafka_prefix") or extras.get("kafkaPrefix")
        if isinstance(prefix, str) and prefix:
            return prefix
        return self.topic_prefix

    def _topic(self, topic: str) -> str:
        prefix = self.active_prefix()
        if topic.startswith(prefix):
            return topic
        return f"{prefix}{topic}"

    async def connect(self) -> Any:
        """Optional real client hook; in-memory store is always used for observe."""
        if self._client_factory is None:
            return self._store
        pin = connection_pin_key(get_sandbox_binding(), kind="kafka")
        if pin in self._clients:
            return self._clients[pin]
        client = self._client_factory()
        self._clients[pin] = client
        return client

    async def close(self) -> None:
        self._clients.clear()

    async def produce(
        self,
        topic: str,
        value: Any,
        *,
        key: Any = None,
        headers: Optional[dict[str, str]] = None,
    ) -> dict[str, Any]:
        full = self._topic(topic)
        entry = self._store.produce(full, value, key=key, headers=headers)
        buf = get_buffer()
        if buf is not None:
            buf.add_mutation(
                plugin=self.name,
                op="PRODUCE",
                target=topic,
                before=None,
                after={
                    "offset": entry["offset"],
                    "key": key,
                    "value": value,
                    "headers": headers or {},
                },
            )
        return entry

    async def consume(
        self,
        topic: str,
        *,
        from_offset: int = 0,
        max_messages: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        full = self._topic(topic)
        messages = self._store.consume(
            full, from_offset=from_offset, max_messages=max_messages
        )
        buf = get_buffer()
        if buf is not None:
            buf.add_read(
                plugin=self.name,
                op="CONSUME",
                target=topic,
                result=messages,
            )
        return messages

    async def snapshot(self, span: SpanContext) -> SnapshotHandle:
        prefix = self.active_prefix()
        topics = self._store.snapshot_topics(prefix)
        return SnapshotHandle(
            plugin=self.name,
            ref=f"kafka://{prefix}",
            created_at=datetime.now(timezone.utc).isoformat(),
            data={
                "topics": topics,
                "prefix": prefix,
                "bootstrap": self.bootstrap_servers,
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
        topics = (handle.data or {}).get("topics") or {}
        self._store.restore_topics(prefix, topics)


def create_kafka_plugin(
    *,
    bootstrap_servers: Optional[str] = None,
    topic_prefix: str = "alibi.",
    store: Optional[_InMemoryKafka] = None,
    client_factory: Optional[Callable[[], Any]] = None,
) -> KafkaPlugin:
    return KafkaPlugin(
        bootstrap_servers=bootstrap_servers,
        topic_prefix=topic_prefix,
        store=store,
        client_factory=client_factory,
    )
