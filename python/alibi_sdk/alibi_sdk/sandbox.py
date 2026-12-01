"""Sandbox binding — isolation modes 1–6."""

from __future__ import annotations

from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Literal, Optional

IsolationMode = Literal[
    "schema_prefix",
    "dedicated_db",
    "warm_pool",
    "docker_session",
    "k8s_job",
    "branch_db",
]

DataPlane = Literal[
    "schema_prefix",
    "dedicated_db",
    "docker_session",
    "k8s_job",
    "branch_db",
]


@dataclass
class SandboxBinding:
    """Resolved data-plane binding for the current request/session."""

    id: str
    project_id: str
    mode: str
    data_plane: str
    sql_schema: str = "alibi_sandbox"
    sql_database: Optional[str] = None
    sql_connection_string: Optional[str] = None
    redis_prefix: str = "alibi:"
    redis_db: int = 1
    redis_url: Optional[str] = None
    docker: Optional[dict[str, Any]] = None
    k8s: Optional[dict[str, Any]] = None
    branch: Optional[dict[str, Any]] = None
    recorder: Optional[str] = None
    extras: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_api(cls, payload: dict[str, Any]) -> "SandboxBinding":
        sql = payload.get("sql") or {}
        redis = payload.get("redis") or {}
        return cls(
            id=str(payload["id"]),
            project_id=str(payload.get("projectId") or ""),
            mode=str(payload.get("mode") or "schema_prefix"),
            data_plane=str(payload.get("dataPlane") or payload.get("mode") or "schema_prefix"),
            sql_schema=str(sql.get("schema") or "alibi_sandbox"),
            sql_database=sql.get("database"),
            sql_connection_string=sql.get("connectionString"),
            redis_prefix=str(redis.get("prefix") or "alibi:"),
            redis_db=int(redis.get("db") if redis.get("db") is not None else 1),
            redis_url=redis.get("url"),
            docker=payload.get("docker"),
            k8s=payload.get("k8s"),
            branch=payload.get("branch"),
            recorder=payload.get("recorder"),
        )


_current_sandbox: ContextVar[Optional[SandboxBinding]] = ContextVar(
    "alibi_sandbox", default=None
)


def get_sandbox_binding() -> Optional[SandboxBinding]:
    return _current_sandbox.get()


def set_sandbox_binding(binding: Optional[SandboxBinding]) -> Any:
    return _current_sandbox.set(binding)


def reset_sandbox_binding(token: Any) -> None:
    _current_sandbox.reset(token)


class SandboxSafetyError(RuntimeError):
    """Raised when fail-closed sandbox safety checks fail."""


def require_pinned_binding(
    *,
    expected_id: Optional[str] = None,
) -> SandboxBinding:
    """
    Fail-closed: a sandbox binding must be active and optionally match expected_id.

    Prevents pooled connections from serving unmarked / cross-sandbox traffic.
    """
    binding = get_sandbox_binding()
    if binding is None:
        raise SandboxSafetyError(
            "sandbox binding required (fail-closed); missing x-alibi-sandbox-id pin"
        )
    if expected_id and binding.id != expected_id:
        raise SandboxSafetyError(
            f"sandbox pin mismatch: expected {expected_id}, got {binding.id}"
        )
    return binding


def connection_pin_key(binding: Optional[SandboxBinding], *, kind: str) -> str:
    """
    Cache key that includes schema/DB so pooled clients cannot leak across sandboxes.
    """
    if binding is None:
        return f"{kind}:unbound"
    if kind == "sql":
        return (
            f"sql:{binding.sql_connection_string or ''}#"
            f"{binding.sql_database or ''}#{binding.sql_schema}"
        )
    if kind == "redis":
        return f"redis:{binding.redis_url or ''}#{binding.redis_db}#{binding.redis_prefix}"
    return f"{kind}:{binding.id}"
