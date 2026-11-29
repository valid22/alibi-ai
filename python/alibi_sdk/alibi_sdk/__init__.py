"""Alibi.AI Python SDK — FastAPI middleware for record & verify-live."""

from .client import ControlPlaneClient
from .context import AlibiMode, SpanContext, get_buffer, get_span
from .core import Alibi, AlibiOptions, alibi_singleton
from .plugin import Plugin, SnapshotHandle, empty_observe
from .plugins import (
    PostgresPlugin,
    RedisPlugin,
    create_postgres_plugin,
    create_redis_plugin,
)
from .sandbox import SandboxBinding, get_sandbox_binding

alibi = alibi_singleton

__all__ = [
    "Alibi",
    "AlibiMode",
    "AlibiOptions",
    "ControlPlaneClient",
    "Plugin",
    "PostgresPlugin",
    "RedisPlugin",
    "SandboxBinding",
    "SnapshotHandle",
    "SpanContext",
    "alibi",
    "create_postgres_plugin",
    "create_redis_plugin",
    "empty_observe",
    "get_buffer",
    "get_sandbox_binding",
    "get_span",
]
