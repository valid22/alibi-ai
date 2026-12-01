"""Offline control-plane queue — buffer uploads when CP is unreachable."""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Optional

from .backoff import env_int

logger = logging.getLogger("alibi.offline_queue")


@dataclass
class QueuedRequest:
    id: str
    method: str
    path: str
    json_body: Any = None
    enqueued_at: float = field(default_factory=time.time)
    attempts: int = 0
    last_error: Optional[str] = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "QueuedRequest":
        return cls(
            id=str(data["id"]),
            method=str(data["method"]),
            path=str(data["path"]),
            json_body=data.get("json_body"),
            enqueued_at=float(data.get("enqueued_at") or time.time()),
            attempts=int(data.get("attempts") or 0),
            last_error=data.get("last_error"),
        )


@dataclass
class FlushResult:
    flushed: int = 0
    remaining: int = 0
    errors: list[str] = field(default_factory=list)


class OfflineQueue:
    """
    FIFO queue of CP write operations.

    Optional disk persistence via ``path`` / ALIBI_OFFLINE_QUEUE_PATH so
    buffered steps survive process restart.
    """

    def __init__(
        self,
        *,
        path: Optional[str] = None,
        max_size: Optional[int] = None,
    ) -> None:
        self.path = path if path is not None else os.environ.get("ALIBI_OFFLINE_QUEUE_PATH")
        self.max_size = (
            max_size
            if max_size is not None
            else env_int("ALIBI_OFFLINE_QUEUE_MAX", 1000)
        )
        self._items: list[QueuedRequest] = []
        self._lock = threading.RLock()
        self._load()

    def _load(self) -> None:
        if not self.path:
            return
        p = Path(self.path)
        if not p.exists():
            return
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                self._items = [QueuedRequest.from_dict(x) for x in raw]
        except Exception:  # noqa: BLE001
            logger.exception("failed to load offline queue from %s", self.path)
            self._items = []

    def _persist(self) -> None:
        if not self.path:
            return
        p = Path(self.path)
        p.parent.mkdir(parents=True, exist_ok=True)
        payload = [item.to_dict() for item in self._items]
        tmp = p.with_suffix(p.suffix + ".tmp")
        tmp.write_text(json.dumps(payload), encoding="utf-8")
        tmp.replace(p)

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)

    def snapshot(self) -> list[QueuedRequest]:
        with self._lock:
            return list(self._items)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()
            self._persist()

    def enqueue(
        self,
        method: str,
        path: str,
        *,
        json_body: Any = None,
    ) -> QueuedRequest:
        item = QueuedRequest(
            id=str(uuid.uuid4()),
            method=method.upper(),
            path=path,
            json_body=json_body,
        )
        with self._lock:
            if len(self._items) >= self.max_size:
                dropped = self._items.pop(0)
                logger.warning(
                    "offline queue full; dropped oldest %s %s (%s)",
                    dropped.method,
                    dropped.path,
                    dropped.id,
                )
            self._items.append(item)
            self._persist()
        logger.info("queued offline CP op %s %s (%s)", method, path, item.id)
        return item

    async def flush(
        self,
        send: Callable[[str, str, Any], Awaitable[Any]],
        *,
        max_items: Optional[int] = None,
    ) -> FlushResult:
        """
        Drain the queue FIFO via ``send(method, path, json_body)``.

        Stops on first failure so ordering of step uploads is preserved.
        """
        result = FlushResult()
        processed = 0
        while True:
            with self._lock:
                if not self._items:
                    break
                if max_items is not None and processed >= max_items:
                    break
                item = self._items[0]
            try:
                await send(item.method, item.path, item.json_body)
                with self._lock:
                    if self._items and self._items[0].id == item.id:
                        self._items.pop(0)
                        self._persist()
                result.flushed += 1
                processed += 1
            except Exception as exc:  # noqa: BLE001
                with self._lock:
                    if self._items and self._items[0].id == item.id:
                        self._items[0].attempts += 1
                        self._items[0].last_error = str(exc)[:500]
                        self._persist()
                result.errors.append(str(exc))
                logger.warning(
                    "offline flush stopped at %s %s: %s",
                    item.method,
                    item.path,
                    exc,
                )
                break
        with self._lock:
            result.remaining = len(self._items)
        return result


_default_queue: Optional[OfflineQueue] = None


def get_offline_queue() -> OfflineQueue:
    global _default_queue
    if _default_queue is None:
        enabled = os.environ.get("ALIBI_OFFLINE_QUEUE", "1") not in (
            "0",
            "false",
            "False",
        )
        if enabled:
            _default_queue = OfflineQueue()
        else:
            # Still construct an empty in-memory queue; enqueue no-ops via max_size=0
            # would drop everything — better leave max_size and let client gate enqueue.
            _default_queue = OfflineQueue(max_size=env_int("ALIBI_OFFLINE_QUEUE_MAX", 1000))
    return _default_queue


def reset_offline_queue_for_tests() -> None:
    global _default_queue
    _default_queue = None


def offline_queue_enabled() -> bool:
    return os.environ.get("ALIBI_OFFLINE_QUEUE", "1") not in ("0", "false", "False")
