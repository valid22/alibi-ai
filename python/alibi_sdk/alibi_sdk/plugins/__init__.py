"""Reference plugins: PostgreSQL + Redis + SQLAlchemy + Kafka + S3 + Queue."""

from .kafka_plugin import KafkaPlugin, create_kafka_plugin
from .queue_plugin import QueuePlugin, create_queue_plugin
from .redis_plugin import RedisPlugin, create_redis_plugin
from .s3_plugin import S3Plugin, create_s3_plugin
from .sql import PostgresPlugin, create_postgres_plugin
from .sqlalchemy_plugin import SQLAlchemyPlugin, create_sqlalchemy_plugin

__all__ = [
    "KafkaPlugin",
    "PostgresPlugin",
    "QueuePlugin",
    "RedisPlugin",
    "S3Plugin",
    "SQLAlchemyPlugin",
    "create_kafka_plugin",
    "create_postgres_plugin",
    "create_queue_plugin",
    "create_redis_plugin",
    "create_s3_plugin",
    "create_sqlalchemy_plugin",
]
