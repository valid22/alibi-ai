"""HTTP client for the Alibi control plane — retry + offline queue."""

from __future__ import annotations

import logging
from typing import Any, Optional

import httpx

from .backoff import env_float, env_int, retry_with_backoff
from .offline_queue import (
    FlushResult,
    OfflineQueue,
    get_offline_queue,
    offline_queue_enabled,
)
from .observability import metrics

logger = logging.getLogger("alibi.client")


def _is_transient(exc: BaseException) -> bool:
    if isinstance(exc, (httpx.TransportError, httpx.TimeoutException)):
        return True
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code in (408, 425, 429, 500, 502, 503, 504)
    return False


class ControlPlaneClient:
    def __init__(
        self,
        base_url: str,
        *,
        timeout: Optional[float] = None,
        max_retries: Optional[int] = None,
        offline_queue: Optional[OfflineQueue] = None,
        enable_offline_queue: Optional[bool] = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._timeout = (
            timeout
            if timeout is not None
            else env_float("ALIBI_CP_TIMEOUT_S", 30.0)
        )
        self._max_retries = (
            max_retries
            if max_retries is not None
            else env_int("ALIBI_CP_MAX_RETRIES", 3)
        )
        self._queue_enabled = (
            enable_offline_queue
            if enable_offline_queue is not None
            else offline_queue_enabled()
        )
        self._queue = offline_queue if offline_queue is not None else get_offline_queue()

    def _url(self, path: str) -> str:
        if not path.startswith("/"):
            path = "/" + path
        # Accept either http://host:4100 or http://host:4100/api
        if self.base_url.endswith("/api"):
            return f"{self.base_url}{path}"
        return f"{self.base_url}/api{path}"

    async def _raw_request(
        self,
        method: str,
        path: str,
        *,
        json: Any = None,
        params: Optional[dict[str, Any]] = None,
    ) -> Any:
        url = self._url(path)
        async with httpx.AsyncClient(timeout=self._timeout) as client:
            res = await client.request(method, url, json=json, params=params)
            if res.status_code >= 400:
                logger.warning(
                    "control-plane %s %s -> %s %s",
                    method,
                    path,
                    res.status_code,
                    res.text[:500],
                )
                res.raise_for_status()
            if res.status_code == 204 or not res.content:
                return None
            return res.json()

    async def _request(
        self,
        method: str,
        path: str,
        *,
        json: Any = None,
        params: Optional[dict[str, Any]] = None,
        queueable: bool = False,
    ) -> Any:
        async def once() -> Any:
            return await self._raw_request(method, path, json=json, params=params)

        try:
            result = await retry_with_backoff(
                once,
                max_retries=self._max_retries,
                retry_on=_is_transient,
            )
            metrics.incr("alibi.cp.request.ok")
            # Opportunistic flush after a successful round-trip.
            if self._queue_enabled and len(self._queue) > 0:
                try:
                    await self.flush_offline_queue()
                except Exception:  # noqa: BLE001
                    logger.exception("opportunistic offline flush failed")
            return result
        except Exception as exc:
            metrics.incr("alibi.cp.request.fail")
            if queueable and self._queue_enabled and _is_transient(exc):
                self._queue.enqueue(method, path, json_body=json)
                metrics.incr("alibi.cp.offline.enqueued")
                return {"queued": True, "method": method, "path": path}
            raise

    async def flush_offline_queue(self, *, max_items: Optional[int] = None) -> FlushResult:
        result = await self._queue.flush(
            lambda method, path, body: self._raw_request(method, path, json=body),
            max_items=max_items,
        )
        if result.flushed:
            metrics.incr("alibi.cp.offline.flushed", float(result.flushed))
        return result

    @property
    def offline_pending(self) -> int:
        return len(self._queue)

    async def start_session(
        self,
        project_id: str,
        *,
        suite_id: Optional[str] = None,
        isolation_mode: Optional[str] = None,
        recorder: Optional[str] = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {}
        if suite_id:
            body["suiteId"] = suite_id
        if isolation_mode:
            body["isolationMode"] = isolation_mode
        if recorder:
            body["recorder"] = recorder
        return await self._request("POST", f"/projects/{project_id}/sessions", json=body)

    async def get_sandbox(self, sandbox_id: str) -> dict[str, Any]:
        return await self._request("GET", f"/sandboxes/{sandbox_id}")

    async def list_sandboxes(self, project_id: str) -> dict[str, Any]:
        return await self._request("GET", f"/projects/{project_id}/sandboxes")

    async def warm_pool(self, project_id: str) -> dict[str, Any]:
        return await self._request("POST", f"/projects/{project_id}/sandboxes/warm", json={})

    async def reap_orphans(
        self, project_id: Optional[str] = None, *, orphan_ttl_ms: Optional[int] = None
    ) -> dict[str, Any]:
        body: dict[str, Any] = {}
        if orphan_ttl_ms is not None:
            body["orphanTtlMs"] = orphan_ttl_ms
        if project_id:
            return await self._request(
                "POST", f"/projects/{project_id}/sandboxes/reap", json=body
            )
        return await self._request("POST", "/sandboxes/reap", json=body)

    async def upload_step(self, session_id: str, step: dict[str, Any]) -> dict[str, Any]:
        return await self._request(
            "POST",
            f"/sessions/{session_id}/steps",
            json=step,
            queueable=True,
        )

    async def stop_session(self, session_id: str) -> dict[str, Any]:
        return await self._request(
            "POST",
            f"/sessions/{session_id}/stop",
            json={},
            queueable=True,
        )

    async def save_case(
        self, session_id: str, *, name: str, suite_id: Optional[str] = None, tags: Optional[list[str]] = None
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"name": name}
        if suite_id:
            body["suiteId"] = suite_id
        if tags:
            body["tags"] = tags
        return await self._request("POST", f"/sessions/{session_id}/save-case", json=body)

    async def get_case(self, case_id: str) -> dict[str, Any]:
        return await self._request("GET", f"/cases/{case_id}")

    async def get_active_baseline(self, project_id: str) -> Optional[dict[str, Any]]:
        data = await self._request("GET", f"/projects/{project_id}/baselines")
        if not isinstance(data, list) or not data:
            return None
        # Prefer active; else highest version (API returns sorted desc)
        project = await self._request("GET", f"/projects/{project_id}")
        active_id = project.get("activeBaselineId") if project else None
        if active_id:
            for b in data:
                if b.get("id") == active_id:
                    return b
        return data[0]

    async def capture_baseline(
        self,
        project_id: str,
        *,
        label: Optional[str] = None,
        schema_fingerprint: Optional[str] = None,
        storage_refs: Optional[dict[str, Any]] = None,
        snapshot: Optional[dict[str, Any]] = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "label": label,
            "schemaFingerprint": schema_fingerprint,
            "storageRefs": storage_refs or {},
            "snapshot": snapshot or {},
        }
        return await self._request(
            "POST", f"/projects/{project_id}/baselines", json=body, queueable=True
        )

    async def start_run(
        self,
        project_id: str,
        *,
        case_id: str,
        baseline_version: Optional[int] = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"caseId": case_id, "mode": "verify"}
        if baseline_version is not None:
            body["baselineVersion"] = baseline_version
        return await self._request("POST", f"/projects/{project_id}/runs", json=body)

    async def report_step_result(
        self, run_id: str, result: dict[str, Any]
    ) -> dict[str, Any]:
        return await self._request(
            "POST",
            f"/runs/{run_id}/steps",
            json=result,
            queueable=True,
        )

    async def finish_run(
        self, run_id: str, *, status: str = "passed"
    ) -> dict[str, Any]:
        return await self._request(
            "POST",
            f"/runs/{run_id}/finish",
            json={"status": status},
            queueable=True,
        )

    async def health(self) -> dict[str, Any]:
        return await self._request("GET", "/health")
