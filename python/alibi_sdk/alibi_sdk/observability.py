"""Structured spans + metrics for the Alibi SDK (record latency, restore, pool wait)."""

from __future__ import annotations

import logging
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Dict, Iterator, Optional

from .redaction import redact_value

logger = logging.getLogger("alibi.observability")


@dataclass
class MetricSample:
    name: str
    value: float
    unit: str = "ms"
    labels: dict[str, str] = field(default_factory=dict)


class MetricsRegistry:
    """In-process metrics sink (exportable; no external deps required)."""

    def __init__(self) -> None:
        self.samples: list[MetricSample] = []
        self.counters: Dict[str, float] = {}

    def observe(
        self,
        name: str,
        value: float,
        *,
        unit: str = "ms",
        labels: Optional[dict[str, str]] = None,
    ) -> None:
        self.samples.append(
            MetricSample(name=name, value=value, unit=unit, labels=labels or {})
        )

    def incr(self, name: str, amount: float = 1.0) -> None:
        self.counters[name] = self.counters.get(name, 0.0) + amount

    def snapshot(self) -> dict[str, Any]:
        return {
            "samples": [
                {
                    "name": s.name,
                    "value": s.value,
                    "unit": s.unit,
                    "labels": s.labels,
                }
                for s in self.samples[-200:]
            ],
            "counters": dict(self.counters),
        }

    def reset(self) -> None:
        self.samples.clear()
        self.counters.clear()


metrics = MetricsRegistry()


@dataclass
class AlibiSpan:
    name: str
    attributes: dict[str, Any] = field(default_factory=dict)
    start_ns: int = 0
    end_ns: int = 0
    status: str = "ok"
    error: Optional[str] = None

    @property
    def duration_ms(self) -> float:
        if not self.end_ns:
            return 0.0
        return (self.end_ns - self.start_ns) / 1_000_000.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "attributes": redact_value(self.attributes),
            "duration_ms": self.duration_ms,
            "status": self.status,
            "error": self.error,
        }


@contextmanager
def span(
    name: str,
    *,
    attributes: Optional[dict[str, Any]] = None,
    metric: Optional[str] = None,
) -> Iterator[AlibiSpan]:
    """Emit a structured span; optionally record duration as a metric."""
    s = AlibiSpan(name=name, attributes=dict(attributes or {}), start_ns=time.perf_counter_ns())
    try:
        yield s
    except Exception as exc:
        s.status = "error"
        s.error = str(exc)
        metrics.incr(f"{name}.errors")
        raise
    finally:
        s.end_ns = time.perf_counter_ns()
        metrics.incr(f"{name}.count")
        metric_name = metric or f"alibi.{name}.duration_ms"
        metrics.observe(metric_name, s.duration_ms, labels={"status": s.status})
        logger.info(
            "alibi.span",
            extra={"alibi_span": s.to_dict()},
        )


def record_pool_wait(ms: float, *, sandbox_id: Optional[str] = None) -> None:
    labels = {"sandbox_id": sandbox_id} if sandbox_id else {}
    metrics.observe("alibi.pool.wait_ms", ms, labels=labels)


def record_restore(ms: float, *, plugin: str) -> None:
    metrics.observe("alibi.restore.duration_ms", ms, labels={"plugin": plugin})


def record_record_latency(ms: float, *, path: str) -> None:
    metrics.observe(
        "alibi.record.latency_ms",
        ms,
        labels={"path": path},
    )
