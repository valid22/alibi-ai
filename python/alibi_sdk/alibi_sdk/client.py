"""HTTP client for the Alibi control plane."""

from __future__ import annotations

import logging
from typing import Any, Optional

import httpx

logger = logging.getLogger("alibi.client")


class ControlPlaneClient:
    def __init__(self, base_url: str, *, timeout: float = 30.0) -> None:
        self.base_url = base_url.rstrip("/")
        self._timeout = timeout

    def _url(self, path: str) -> str:
        if not path.startswith("/"):
            path = "/" + path
        # Accept either http://host:4100 or http://host:4100/api
        if self.base_url.endswith("/api"):
            return f"{self.base_url}{path}"
        return f"{self.base_url}/api{path}"

    async def _request(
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

    async def upload_step(self, session_id: str, step: dict[str, Any]) -> dict[str, Any]:
        return await self._request("POST", f"/sessions/{session_id}/steps", json=step)

    async def stop_session(self, session_id: str) -> dict[str, Any]:
        return await self._request("POST", f"/sessions/{session_id}/stop", json={})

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
            "POST", f"/projects/{project_id}/baselines", json=body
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
        return await self._request("POST", f"/runs/{run_id}/steps", json=result)

    async def finish_run(
        self, run_id: str, *, status: str = "passed"
    ) -> dict[str, Any]:
        return await self._request(
            "POST", f"/runs/{run_id}/finish", json={"status": status}
        )

    async def health(self) -> dict[str, Any]:
        return await self._request("GET", "/health")
