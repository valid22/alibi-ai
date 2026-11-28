"""Alibi Python SDK — FastAPI middleware stub."""

from __future__ import annotations

import os
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Literal, Optional, Sequence

from starlette.middleware.base import RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

AlibiMode = Literal["off", "record", "verify"]


@dataclass
class Plugin:
    """Minimal plugin protocol mirror of @alibi/plugin-contract."""

    name: str

    async def snapshot(self, span: dict[str, Any]) -> dict[str, Any]:
        return {"plugin": self.name, "ref": f"{self.name}-stub"}

    async def observe(self, span: dict[str, Any]) -> dict[str, Any]:
        return {"mutations": [], "reads": []}

    async def diff(
        self, span: dict[str, Any], expected: dict[str, Any], actual: dict[str, Any]
    ) -> dict[str, Any]:
        return {"passed": True, "entries": []}

    async def restore(self, span: dict[str, Any], handle: dict[str, Any]) -> None:
        return None


@dataclass
class AlibiOptions:
    project: str
    plugins: Sequence[Plugin] = field(default_factory=list)
    control_plane_url: Optional[str] = None
    sandbox_header: str = "x-alibi-sandbox"


class Alibi:
    def __init__(self) -> None:
        self.options: Optional[AlibiOptions] = None

    def init(
        self,
        *,
        project: str,
        plugins: Optional[Sequence[Plugin]] = None,
        control_plane_url: Optional[str] = None,
        sandbox_header: str = "x-alibi-sandbox",
    ) -> None:
        self.options = AlibiOptions(
            project=project,
            plugins=list(plugins or []),
            control_plane_url=control_plane_url
            or os.environ.get("ALIBI_CONTROL_PLANE_URL"),
            sandbox_header=sandbox_header,
        )

    def get_mode(self) -> AlibiMode:
        raw = os.environ.get("ALIBI_MODE", "off")
        if raw in ("off", "record", "verify"):
            return raw  # type: ignore[return-value]
        return "off"

    async def middleware(
        self, request: Request, call_next: RequestResponseEndpoint
    ) -> Response:
        mode = self.get_mode()
        if mode == "off" or self.options is None:
            return await call_next(request)

        header = self.options.sandbox_header
        is_sandbox = bool(request.headers.get(header))
        if mode == "verify" and not is_sandbox:
            return await call_next(request)

        span = {
            "span_id": str(uuid.uuid4()),
            "request_id": request.headers.get("x-request-id") or str(uuid.uuid4()),
            "project_id": self.options.project,
            "mode": mode,
        }

        # TODO(record): observe plugins after response; POST step to control plane
        # TODO(verify): restore baseline, diff mutations/reads, report run
        response = await call_next(request)
        response.headers["x-alibi-span-id"] = span["span_id"]
        return response


alibi = Alibi()

__all__ = ["Alibi", "AlibiMode", "Plugin", "alibi"]
