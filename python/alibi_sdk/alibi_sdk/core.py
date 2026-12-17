"""Alibi FastAPI middleware — record & verify modes."""

from __future__ import annotations

import json
import logging
import os
import uuid
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence

from starlette.middleware.base import RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from .client import ControlPlaneClient
from .context import AlibiMode, SpanContext, begin_span, end_span
from .observability import metrics, record_record_latency, record_restore, span as obs_span
from .plugin import Plugin, SnapshotHandle
from .redaction import redact_headers, redact_value
from .sandbox import (
    SandboxBinding,
    reset_sandbox_binding,
    set_sandbox_binding,
)

logger = logging.getLogger("alibi.sdk")


def _parse_public_paths(raw: Optional[str]) -> tuple[str, ...]:
    """Parse colon- or comma-separated public path prefixes from env."""
    if not raw:
        return ()
    parts = []
    for chunk in raw.replace(",", ":").split(":"):
        p = chunk.strip()
        if p:
            parts.append(p if p.startswith("/") else f"/{p}")
    return tuple(parts)


def is_public_path(path: str, public_paths: Sequence[str]) -> bool:
    """True when path is exempt from sandbox fail-closed (static UI, etc.)."""
    for prefix in public_paths:
        if prefix == "/":
            if path == "/":
                return True
            continue
        normalized = prefix.rstrip("/") or "/"
        if path == normalized or path.startswith(normalized + "/"):
            return True
    return False


@dataclass
class AlibiOptions:
    project: str
    plugins: Sequence[Plugin] = field(default_factory=list)
    control_plane_url: Optional[str] = None
    sandbox_header: str = "x-alibi-sandbox"
    session_id: Optional[str] = None
    run_id: Optional[str] = None
    case_id: Optional[str] = None
    sandbox_id: Optional[str] = None
    # Fail-closed: require sandbox header in record/verify (default on).
    fail_closed: bool = True
    # Redact secrets/PII from uploaded step bodies.
    redact: bool = True
    # Path prefixes that skip middleware (HTML/static). API routes stay fail-closed.
    public_paths: tuple[str, ...] = ()


class Alibi:
    def __init__(self) -> None:
        self.options: Optional[AlibiOptions] = None
        self._client: Optional[ControlPlaneClient] = None
        self._verify_step_counter: int = 0
        self._baseline_restored_for_run: Optional[str] = None
        self._case_cache: Optional[dict[str, Any]] = None
        self._baseline_handles: dict[str, SnapshotHandle] = {}
        self._sandbox_cache: dict[str, SandboxBinding] = {}

    def init(
        self,
        *,
        project: str,
        plugins: Optional[Sequence[Plugin]] = None,
        control_plane_url: Optional[str] = None,
        sandbox_header: Optional[str] = None,
        session_id: Optional[str] = None,
        run_id: Optional[str] = None,
        case_id: Optional[str] = None,
        sandbox_id: Optional[str] = None,
        fail_closed: Optional[bool] = None,
        redact: Optional[bool] = None,
        public_paths: Optional[Sequence[str]] = None,
    ) -> None:
        header = (
            sandbox_header
            or os.environ.get("ALIBI_SANDBOX_HEADER")
            or "x-alibi-sandbox"
        )
        if fail_closed is None:
            fail_closed = os.environ.get("ALIBI_FAIL_CLOSED", "1") not in (
                "0",
                "false",
                "False",
            )
        if redact is None:
            redact = os.environ.get("ALIBI_REDACT", "1") not in ("0", "false", "False")
        if public_paths is None:
            paths = _parse_public_paths(os.environ.get("ALIBI_PUBLIC_PATHS"))
        else:
            paths = tuple(
                p if str(p).startswith("/") else f"/{p}" for p in public_paths
            )
        self.options = AlibiOptions(
            project=project,
            plugins=list(plugins or []),
            control_plane_url=control_plane_url
            or os.environ.get("ALIBI_CONTROL_PLANE_URL"),
            sandbox_header=header,
            session_id=session_id or os.environ.get("ALIBI_SESSION_ID"),
            run_id=run_id or os.environ.get("ALIBI_RUN_ID"),
            case_id=case_id or os.environ.get("ALIBI_CASE_ID"),
            sandbox_id=sandbox_id or os.environ.get("ALIBI_SANDBOX_ID"),
            fail_closed=bool(fail_closed),
            redact=bool(redact),
            public_paths=paths,
        )
        self._client = None
        self._verify_step_counter = 0
        self._baseline_restored_for_run = None
        self._case_cache = None
        self._sandbox_cache = {}

    def reset_verify_state(self) -> None:
        self._verify_step_counter = 0
        self._baseline_restored_for_run = None
        self._case_cache = None

    def get_mode(self, request: Optional[Request] = None) -> AlibiMode:
        # Per-request override (sandbox only) so control-plane verify-live can
        # flip mode without restarting the target process.
        if request is not None:
            header = (
                (self.options.sandbox_header if self.options else None)
                or "x-alibi-sandbox"
            )
            if request.headers.get(header):
                override = request.headers.get("x-alibi-mode")
                if override in ("off", "record", "verify"):
                    return override  # type: ignore[return-value]
        raw = os.environ.get("ALIBI_MODE", "off")
        if raw in ("off", "record", "verify"):
            return raw  # type: ignore[return-value]
        return "off"

    def client(self) -> Optional[ControlPlaneClient]:
        if self.options is None or not self.options.control_plane_url:
            return None
        if self._client is None:
            self._client = ControlPlaneClient(self.options.control_plane_url)
        return self._client

    def _session_id(self, request: Request) -> Optional[str]:
        assert self.options is not None
        return (
            request.headers.get("x-alibi-session-id")
            or self.options.session_id
            or os.environ.get("ALIBI_SESSION_ID")
        )

    def _run_id(self, request: Request) -> Optional[str]:
        assert self.options is not None
        return (
            request.headers.get("x-alibi-run-id")
            or self.options.run_id
            or os.environ.get("ALIBI_RUN_ID")
        )

    def _case_id(self, request: Request) -> Optional[str]:
        assert self.options is not None
        return (
            request.headers.get("x-alibi-case-id")
            or self.options.case_id
            or os.environ.get("ALIBI_CASE_ID")
        )

    def _sandbox_id(self, request: Request) -> Optional[str]:
        assert self.options is not None
        return (
            request.headers.get("x-alibi-sandbox-id")
            or self.options.sandbox_id
            or os.environ.get("ALIBI_SANDBOX_ID")
        )

    async def resolve_sandbox(
        self, sandbox_id: Optional[str]
    ) -> Optional[SandboxBinding]:
        if not sandbox_id:
            return None
        if sandbox_id in self._sandbox_cache:
            return self._sandbox_cache[sandbox_id]
        client = self.client()
        if not client:
            return None
        try:
            payload = await client.get_sandbox(sandbox_id)
            binding = SandboxBinding.from_api(payload)
            self._sandbox_cache[sandbox_id] = binding
            return binding
        except Exception:
            logger.exception("failed to resolve sandbox %s", sandbox_id)
            return None

    async def middleware(
        self, request: Request, call_next: RequestResponseEndpoint
    ) -> Response:
        mode = self.get_mode(request)
        if mode == "off" or self.options is None:
            return await call_next(request)

        # Static / HTML public paths skip fail-closed and recording.
        if is_public_path(request.url.path, self.options.public_paths):
            return await call_next(request)

        header = self.options.sandbox_header
        is_sandbox = bool(request.headers.get(header))
        # Fail-closed: require sandbox header in record/verify.
        # Escape hatches: ALIBI_FAIL_CLOSED=0 or ALIBI_RECORD_ALL=1 (record only).
        if not is_sandbox:
            allow_unmarked = (
                not self.options.fail_closed
                or (mode == "record" and os.environ.get("ALIBI_RECORD_ALL") == "1")
            )
            if not allow_unmarked:
                from starlette.responses import JSONResponse

                metrics.incr("alibi.sandbox.rejected")
                return JSONResponse(
                    {
                        "error": "sandbox header required (fail-closed)",
                        "header": header,
                        "mode": mode,
                    },
                    status_code=403,
                )
            return await call_next(request)

        sandbox_id = self._sandbox_id(request)
        binding = await self.resolve_sandbox(sandbox_id)
        if self.options.fail_closed and sandbox_id and binding is None and self.client():
            from starlette.responses import JSONResponse

            metrics.incr("alibi.sandbox.unresolved")
            return JSONResponse(
                {
                    "error": "sandbox id could not be resolved (fail-closed)",
                    "sandboxId": sandbox_id,
                },
                status_code=403,
            )
        sandbox_token = set_sandbox_binding(binding)

        span = SpanContext(
            span_id=str(uuid.uuid4()),
            request_id=request.headers.get("x-request-id") or str(uuid.uuid4()),
            project_id=self.options.project,
            mode=mode,
            session_id=self._session_id(request),
            run_id=self._run_id(request),
            case_id=self._case_id(request),
        )
        if sandbox_id:
            span.extras["sandbox_id"] = sandbox_id
        if binding:
            span.extras["sandbox_mode"] = binding.mode

        # Capture request body; Starlette/FastAPI re-read via receive channel
        req_body: Any = None
        if request.method in ("POST", "PUT", "PATCH"):
            try:
                raw = await request.body()
                if raw:
                    try:
                        req_body = json.loads(raw)
                    except json.JSONDecodeError:
                        req_body = raw.decode("utf-8", errors="replace")

                async def receive() -> dict[str, Any]:
                    return {"type": "http.request", "body": raw, "more_body": False}

                request = Request(request.scope, receive)
            except Exception:
                req_body = None

        if mode == "verify":
            try:
                await self._ensure_baseline_restored(span, request.headers.get("x-alibi-baseline-id"))
            except Exception:
                reset_sandbox_binding(sandbox_token)
                raise

        tokens = begin_span(span)
        error: Optional[BaseException] = None
        response: Optional[Response] = None
        resp_body: Any = None
        status_code = 500
        t0 = __import__("time").perf_counter()
        try:
            with obs_span(
                "request",
                attributes={
                    "mode": mode,
                    "path": request.url.path,
                    "method": request.method,
                    "sandbox_id": sandbox_id,
                },
                metric="alibi.request.duration_ms",
            ):
                response = await call_next(request)
                status_code = response.status_code
                # Buffer response body for recording (consume + rebuild)
                if hasattr(response, "body_iterator"):
                    chunks: list[bytes] = []
                    async for chunk in response.body_iterator:
                        if isinstance(chunk, str):
                            chunks.append(chunk.encode("utf-8"))
                        else:
                            chunks.append(chunk)
                    body_bytes = b"".join(chunks)
                    try:
                        resp_body = json.loads(body_bytes) if body_bytes else None
                    except json.JSONDecodeError:
                        resp_body = body_bytes.decode("utf-8", errors="replace")
                    from starlette.responses import Response as StarletteResponse

                    response = StarletteResponse(
                        content=body_bytes,
                        status_code=response.status_code,
                        headers=dict(response.headers),
                        media_type=response.media_type,
                    )
        except BaseException as exc:
            error = exc
            raise
        finally:
            obs: dict[str, Any] = {"mutations": [], "reads": []}
            try:
                if error is None:
                    obs = await self._collect_observations(span)
            except Exception:
                logger.exception("alibi observe failed")
            end_span(tokens)
            if error is None and response is not None:
                try:
                    if mode == "record":
                        await self._record_step(
                            request, span, req_body, status_code, resp_body, obs
                        )
                        record_record_latency(
                            (__import__("time").perf_counter() - t0) * 1000,
                            path=request.url.path,
                        )
                    elif mode == "verify":
                        await self._verify_step(
                            request, span, req_body, status_code, resp_body, obs
                        )
                except Exception:
                    logger.exception("alibi post-request hook failed")
            reset_sandbox_binding(sandbox_token)

        assert response is not None
        response.headers["x-alibi-span-id"] = span.span_id
        if sandbox_id:
            response.headers["x-alibi-sandbox-id"] = sandbox_id
        return response

    async def _collect_observations(self, span: SpanContext) -> dict[str, Any]:
        mutations: list[dict[str, Any]] = []
        reads: list[dict[str, Any]] = []
        assert self.options is not None
        for plugin in self.options.plugins:
            obs = await plugin.observe(span)
            mutations.extend(obs.get("mutations") or [])
            reads.extend(obs.get("reads") or [])
        return {"mutations": mutations, "reads": reads}

    async def _record_step(
        self,
        request: Request,
        span: SpanContext,
        req_body: Any,
        status: int,
        resp_body: Any,
        obs: dict[str, Any],
    ) -> None:
        session_id = span.session_id
        client = self.client()
        headers = {
            k: v
            for k, v in request.headers.items()
            if k.lower()
            in (
                "content-type",
                "accept",
                "x-alibi-sandbox",
                "x-request-id",
            )
        }
        body = req_body
        response_body = resp_body
        mutations = obs["mutations"]
        reads = obs["reads"]
        if self.options and self.options.redact:
            headers = redact_headers(headers)
            body = redact_value(body)
            response_body = redact_value(response_body)
            mutations = redact_value(mutations)  # type: ignore[assignment]
            reads = redact_value(reads)  # type: ignore[assignment]
        step = {
            "request": {
                "method": request.method,
                "path": request.url.path,
                "headers": headers,
                "body": body,
            },
            "response": {"status": status, "body": response_body},
            "mutations": mutations,
            "reads": reads,
            "assertions": [],
            "ignoreRules": [
                {"path": "*.created_at", "reason": "volatile"},
                {"path": "*.createdAt", "reason": "volatile"},
                {"path": "*.updated_at", "reason": "volatile"},
                {"path": "*.updatedAt", "reason": "volatile"},
                {"path": "*.id", "reason": "generated id"},
            ],
        }
        if client and session_id:
            await client.upload_step(session_id, step)
        else:
            logger.debug(
                "record step (no upload): %s %s mutations=%d",
                request.method,
                request.url.path,
                len(obs["mutations"]),
            )

    async def _ensure_baseline_restored(self, span: SpanContext, required_id: Optional[str] = None) -> None:
        run_id = span.run_id
        if not run_id:
            return
        if self._baseline_restored_for_run == run_id:
            return
        assert self.options is not None
        client = self.client()
        handles = self._baseline_handles
        # Prefer snapshot data from control plane active baseline
        snapshot_by_plugin: dict[str, Any] = {}
        if client:
            try:
                baseline = await client.get_active_baseline(self.options.project)
                if required_id and (not baseline or baseline.get("id") != required_id):
                    raise RuntimeError("active baseline changed")
                if baseline and baseline.get("snapshot"):
                    snapshot_by_plugin = baseline["snapshot"]
            except Exception:
                if required_id:
                    raise
                logger.exception("failed to load active baseline")

        for plugin in self.options.plugins:
            data = snapshot_by_plugin.get(plugin.name)
            if required_id and data is None:
                raise RuntimeError("missing snapshot for " + plugin.name)
            handle = handles.get(plugin.name)
            if data is not None:
                handle = SnapshotHandle(
                    plugin=plugin.name,
                    ref=f"cp:{plugin.name}",
                    created_at="",
                    data=data,
                )
            if handle is None:
                # Capture current state as fallback baseline on first verify
                handle = await plugin.snapshot(span)
                handles[plugin.name] = handle
            t0 = __import__("time").perf_counter()
            with obs_span(
                "restore",
                attributes={"plugin": plugin.name, "run_id": run_id},
            ):
                await plugin.restore(span, handle)
            record_restore(
                (__import__("time").perf_counter() - t0) * 1000,
                plugin=plugin.name,
            )
        self._case_cache = None
        self._baseline_restored_for_run = run_id
        self._verify_step_counter = 0

    async def _verify_step(
        self,
        request: Request,
        span: SpanContext,
        req_body: Any,
        status: int,
        resp_body: Any,
        obs: dict[str, Any],
    ) -> None:
        assert self.options is not None
        client = self.client()
        case_id = span.case_id
        run_id = span.run_id

        expected_step: Optional[dict[str, Any]] = None
        if client and case_id:
            if self._case_cache is None or self._case_cache.get("id") != case_id:
                self._case_cache = await client.get_case(case_id)
            steps = self._case_cache.get("steps") or []
            idx = self._verify_step_counter
            if idx < len(steps):
                expected_step = steps[idx]
            self._verify_step_counter += 1
        else:
            self._verify_step_counter += 1

        diffs: list[dict[str, Any]] = []
        passed = True

        if expected_step is not None:
            # Response status check
            exp_status = (expected_step.get("response") or {}).get("status")
            if exp_status is not None and exp_status != status:
                passed = False
                diffs.append(
                    {
                        "plugin": "http",
                        "target": "response.status",
                        "message": f"status expected {exp_status}, got {status}",
                        "expected": exp_status,
                        "actual": status,
                    }
                )

            exp_mutations = expected_step.get("mutations") or []
            act_mutations = obs["mutations"]
            # Diff per plugin
            for plugin in self.options.plugins:
                exp = {
                    "mutations": [
                        m for m in exp_mutations if m.get("plugin") == plugin.name
                    ],
                    "reads": [
                        r
                        for r in (expected_step.get("reads") or [])
                        if r.get("plugin") == plugin.name
                    ],
                }
                act = {
                    "mutations": [
                        m for m in act_mutations if m.get("plugin") == plugin.name
                    ],
                    "reads": [
                        r for r in obs["reads"] if r.get("plugin") == plugin.name
                    ],
                }
                # Apply ignore rules (strip volatile paths before compare)
                ignore = expected_step.get("ignoreRules") or []
                exp_n = _apply_ignores(exp, ignore)
                act_n = _apply_ignores(act, ignore)
                result = await plugin.diff(span, exp_n, act_n)
                if not result.get("passed", True):
                    passed = False
                    for entry in result.get("entries") or []:
                        diffs.append(
                            {
                                "plugin": plugin.name,
                                "target": entry.get("target", plugin.name),
                                "message": entry.get("message", "diff"),
                                "expected": entry.get("expected"),
                                "actual": entry.get("actual"),
                            }
                        )
        if client and run_id:
            await client.report_step_result(
                run_id,
                {
                    "stepId": (expected_step or {}).get("id"),
                    "order": (expected_step or {}).get("order")
                    or self._verify_step_counter,
                    "passed": passed,
                    "diffs": diffs,
                    "actual": {
                        "baselineId": request.headers.get("x-alibi-baseline-id"),
                        "plugins": [plugin.name for plugin in self.options.plugins],
                        "request": {
                            "method": request.method,
                            "path": request.url.path,
                            "body": req_body,
                        },
                        "response": {"status": status, "body": resp_body},
                        "mutations": obs["mutations"],
                        "reads": obs["reads"],
                    },
                },
            )

    async def capture_baseline(
        self, *, label: Optional[str] = None
    ) -> dict[str, SnapshotHandle]:
        """Snapshot all plugins and optionally upload to control plane."""
        assert self.options is not None
        span = SpanContext(
            span_id=str(uuid.uuid4()),
            request_id=str(uuid.uuid4()),
            project_id=self.options.project,
            mode="record",
        )
        handles: dict[str, SnapshotHandle] = {}
        snapshot_payload: dict[str, Any] = {}
        for plugin in self.options.plugins:
            handle = await plugin.snapshot(span)
            handles[plugin.name] = handle
            self._baseline_handles[plugin.name] = handle
            snapshot_payload[plugin.name] = handle.data
        client = self.client()
        if client:
            storage_refs = {
                name: h.ref for name, h in handles.items()
            }
            await client.capture_baseline(
                self.options.project,
                label=label,
                schema_fingerprint="+".join(
                    f"{n}:{h.ref}" for n, h in sorted(handles.items())
                ),
                storage_refs=storage_refs,
                snapshot=snapshot_payload,
            )
        return handles


def _apply_ignores(obs: dict[str, Any], rules: list[dict[str, Any]]) -> dict[str, Any]:
    """Shallow scrub of known volatile fields for comparison."""
    import copy

    out = copy.deepcopy(obs)
    volatile_keys = {"created_at", "createdAt", "updated_at", "updatedAt"}
    for rule in rules:
        path = rule.get("path") or ""
        if path.startswith("*.") or path.endswith("id"):
            # strip matching keys from nested dicts
            pass
    for kind in ("mutations", "reads"):
        for item in out.get(kind) or []:
            for field in ("before", "after", "result"):
                val = item.get(field)
                if isinstance(val, dict):
                    for vk in list(val.keys()):
                        if vk in volatile_keys or vk == "id":
                            # Only strip id when ignore rule mentions id
                            if vk == "id":
                                if any(
                                    "id" in (r.get("path") or "") for r in rules
                                ):
                                    val.pop(vk, None)
                            else:
                                val.pop(vk, None)
                elif isinstance(val, list):
                    for row in val:
                        if isinstance(row, dict):
                            for vk in list(row.keys()):
                                if vk in volatile_keys:
                                    row.pop(vk, None)
                                if vk == "id" and any(
                                    "id" in (r.get("path") or "") for r in rules
                                ):
                                    row.pop(vk, None)
    return out


alibi_singleton = Alibi()
