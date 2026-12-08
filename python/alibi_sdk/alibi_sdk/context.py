"""Request-span context for plugin observation buffers."""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Iterator, Literal, Optional

AlibiMode = Literal["off", "record", "verify"]


@dataclass
class SpanContext:
    span_id: str
    request_id: str
    project_id: str
    mode: AlibiMode
    session_id: Optional[str] = None
    run_id: Optional[str] = None
    case_id: Optional[str] = None
    step_order: Optional[int] = None
    extras: dict[str, Any] = field(default_factory=dict)


@dataclass
class ObservationBuffer:
    """Per-span buffer that SQL/Redis wrappers append into."""

    mutations: list[dict[str, Any]] = field(default_factory=list)
    reads: list[dict[str, Any]] = field(default_factory=list)

    def clear(self) -> None:
        self.mutations.clear()
        self.reads.clear()

    def add_mutation(
        self,
        *,
        plugin: str,
        op: str,
        target: str,
        before: Any = None,
        after: Any = None,
    ) -> None:
        self.mutations.append(
            {
                "plugin": plugin,
                "op": op,
                "target": target,
                "before": before,
                "after": after,
            }
        )

    def add_read(
        self,
        *,
        plugin: str,
        op: str,
        target: str,
        result: Any = None,
    ) -> None:
        self.reads.append(
            {
                "plugin": plugin,
                "op": op,
                "target": target,
                "result": result,
            }
        )


_current_span: ContextVar[Optional[SpanContext]] = ContextVar(
    "alibi_span", default=None
)
_current_buffer: ContextVar[Optional[ObservationBuffer]] = ContextVar(
    "alibi_buffer", default=None
)


def get_span() -> Optional[SpanContext]:
    return _current_span.get()


def get_buffer() -> Optional[ObservationBuffer]:
    return _current_buffer.get()


def begin_span(span: SpanContext) -> tuple[Any, Any]:
    """Bind span + fresh buffer; returns tokens for reset."""
    buf = ObservationBuffer()
    t1 = _current_span.set(span)
    t2 = _current_buffer.set(buf)
    return t1, t2


def end_span(tokens: tuple[Any, Any]) -> ObservationBuffer:
    buf = _current_buffer.get() or ObservationBuffer()
    t1, t2 = tokens
    _current_span.reset(t1)
    _current_buffer.reset(t2)
    return buf


@contextmanager
def suspend_observations() -> Iterator[None]:
    """
    Temporarily disable mutation/read capture on the current span.

    Used by demos to auto-seed sandbox data without polluting the recorded
    step (so verify-live still matches after baseline restore).
    """
    token = _current_buffer.set(None)
    try:
        yield
    finally:
        _current_buffer.reset(token)
