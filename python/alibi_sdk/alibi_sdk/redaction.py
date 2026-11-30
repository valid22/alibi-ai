"""Secret / PII redaction for bodies, SQL, and observation payloads."""

from __future__ import annotations

import re
from typing import Any, Iterable, Optional

_SECRET_KEY_RE = re.compile(
    r"(password|passwd|secret|token|authorization|api[_-]?key|ssn|"
    r"credit[_-]?card|cookie|private[_-]?key)",
    re.IGNORECASE,
)

_SQL_LITERAL_RE = re.compile(
    r"(?i)(password|token|secret|api_key)\s*=\s*'([^']*)'"
)

DEFAULT_PII_PATHS = (
    "*.password",
    "*.ssn",
    "*.email",
    "*.phone",
    "*.creditCard",
    "*.authorization",
    "headers.authorization",
    "headers.cookie",
)

REDACTED = "[REDACTED]"


def redact_sql(sql: str) -> str:
    """Mask sensitive literals in SQL text."""
    return _SQL_LITERAL_RE.sub(lambda m: f"{m.group(1)}='{REDACTED}'", sql)


def _path_matches(path: str, patterns: Iterable[str]) -> bool:
    lower = path.lower()
    for p in patterns:
        norm = p[2:].lower() if p.startswith("*.") else p.lower()
        if lower == norm or lower.endswith(f".{norm}") or lower == p.lower():
            return True
    return False


def redact_value(
    value: Any,
    *,
    extra_paths: Optional[Iterable[str]] = None,
    path: str = "",
) -> Any:
    """Recursively redact secrets/PII from JSON-ish structures."""
    patterns = list(DEFAULT_PII_PATHS)
    if extra_paths:
        patterns.extend(extra_paths)

    if value is None:
        return value
    if isinstance(value, list):
        return [
            redact_value(v, extra_paths=patterns, path=f"{path}[{i}]")
            for i, v in enumerate(value)
        ]
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for k, v in value.items():
            child = f"{path}.{k}" if path else k
            if _SECRET_KEY_RE.search(str(k)) or _path_matches(child, patterns) or _path_matches(
                str(k), patterns
            ):
                out[k] = REDACTED
            else:
                out[k] = redact_value(v, extra_paths=patterns, path=child)
        return out
    if isinstance(value, str) and path and _path_matches(path, patterns):
        return REDACTED
    return value


def redact_headers(headers: dict[str, str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for k, v in headers.items():
        if _SECRET_KEY_RE.search(k):
            out[k] = REDACTED
        else:
            out[k] = v
    return out
