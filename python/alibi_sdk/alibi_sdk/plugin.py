"""Plugin contract: snapshot · observe · diff · restore."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional, Protocol, runtime_checkable

from .context import SpanContext, get_buffer


@dataclass
class SnapshotHandle:
    plugin: str
    ref: str
    created_at: str
    data: Optional[dict[str, Any]] = None


def empty_observe() -> dict[str, Any]:
    return {"mutations": [], "reads": []}


@runtime_checkable
class PluginProtocol(Protocol):
    name: str

    async def snapshot(self, span: SpanContext) -> SnapshotHandle: ...

    async def observe(self, span: SpanContext) -> dict[str, Any]: ...

    async def diff(
        self,
        span: SpanContext,
        expected: dict[str, Any],
        actual: dict[str, Any],
    ) -> dict[str, Any]: ...

    async def restore(self, span: SpanContext, handle: SnapshotHandle) -> None: ...


class Plugin:
    """Base plugin. Subclasses implement real snapshot/observe/diff/restore."""

    name: str = "base"

    async def snapshot(self, span: SpanContext) -> SnapshotHandle:
        from datetime import datetime, timezone

        return SnapshotHandle(
            plugin=self.name,
            ref=f"{self.name}-empty",
            created_at=datetime.now(timezone.utc).isoformat(),
        )

    async def observe(self, span: SpanContext) -> dict[str, Any]:
        """Drain in-span observations for this plugin from the context buffer."""
        buf = get_buffer()
        if buf is None:
            return empty_observe()
        mutations = [m for m in buf.mutations if m.get("plugin") == self.name]
        reads = [r for r in buf.reads if r.get("plugin") == self.name]
        return {"mutations": mutations, "reads": reads}

    async def diff(
        self,
        span: SpanContext,
        expected: dict[str, Any],
        actual: dict[str, Any],
    ) -> dict[str, Any]:
        entries: list[dict[str, Any]] = []
        exp_m = expected.get("mutations") or []
        act_m = actual.get("mutations") or []
        if _norm(exp_m) != _norm(act_m):
            entries.append(
                {
                    "target": f"{self.name}:mutations",
                    "message": "mutation set differs",
                    "expected": exp_m,
                    "actual": act_m,
                }
            )
        exp_r = expected.get("reads") or []
        act_r = actual.get("reads") or []
        if _norm(exp_r) != _norm(act_r):
            entries.append(
                {
                    "target": f"{self.name}:reads",
                    "message": "read set differs",
                    "expected": exp_r,
                    "actual": act_r,
                }
            )
        return {"passed": len(entries) == 0, "entries": entries}

    async def restore(self, span: SpanContext, handle: SnapshotHandle) -> None:
        return None


def _norm(value: Any) -> str:
    import json

    return json.dumps(value, sort_keys=True, default=str)
