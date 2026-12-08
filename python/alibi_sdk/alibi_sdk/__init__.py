"""Alibi.AI Python SDK — FastAPI middleware for record & verify-live."""

from .backoff import compute_backoff_ms, retry_with_backoff
from .client import ControlPlaneClient
from .context import (
    AlibiMode,
    SpanContext,
    get_buffer,
    get_span,
    suspend_observations,
)
from .core import Alibi, AlibiOptions, alibi_singleton
from .observability import metrics
from .offline_queue import OfflineQueue, FlushResult, get_offline_queue
from .plugin import Plugin, SnapshotHandle, empty_observe
from .plugins import (
    KafkaPlugin,
    PostgresPlugin,
    QueuePlugin,
    RedisPlugin,
    S3Plugin,
    SQLAlchemyPlugin,
    create_kafka_plugin,
    create_postgres_plugin,
    create_queue_plugin,
    create_redis_plugin,
    create_s3_plugin,
    create_sqlalchemy_plugin,
)
from .redaction import redact_sql, redact_value
from .sandbox import (
    SandboxBinding,
    SandboxSafetyError,
    get_sandbox_binding,
    require_pinned_binding,
)

alibi = alibi_singleton

__all__ = [
    "Alibi",
    "AlibiMode",
    "AlibiOptions",
    "ControlPlaneClient",
    "FlushResult",
    "KafkaPlugin",
    "OfflineQueue",
    "Plugin",
    "PostgresPlugin",
    "QueuePlugin",
    "RedisPlugin",
    "S3Plugin",
    "SQLAlchemyPlugin",
    "SandboxBinding",
    "SandboxSafetyError",
    "SnapshotHandle",
    "SpanContext",
    "alibi",
    "compute_backoff_ms",
    "create_kafka_plugin",
    "create_postgres_plugin",
    "create_queue_plugin",
    "create_redis_plugin",
    "create_s3_plugin",
    "create_sqlalchemy_plugin",
    "empty_observe",
    "get_buffer",
    "get_offline_queue",
    "get_sandbox_binding",
    "get_span",
    "metrics",
    "redact_sql",
    "redact_value",
    "require_pinned_binding",
    "retry_with_backoff",
    "suspend_observations",
]
