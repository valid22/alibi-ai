"""Exponential backoff with full jitter for CP connectivity + pool waits."""

from __future__ import annotations

import asyncio
import os
import random
from typing import Awaitable, Callable, Optional, TypeVar

T = TypeVar("T")


def env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or raw == "":
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def compute_backoff_ms(
    attempt: int,
    *,
    base_ms: Optional[float] = None,
    max_ms: Optional[float] = None,
) -> float:
    """
    Full-jitter exponential backoff.

    attempt=0 → [0, base]; attempt=1 → [0, 2*base]; capped at max_ms.
    """
    base = base_ms if base_ms is not None else env_float("ALIBI_CP_BACKOFF_BASE_MS", 100.0)
    maximum = max_ms if max_ms is not None else env_float("ALIBI_CP_BACKOFF_MAX_MS", 5_000.0)
    exp = min(maximum, base * (2 ** max(0, attempt)))
    return random.random() * exp


async def retry_with_backoff(
    fn: Callable[[], Awaitable[T]],
    *,
    max_retries: Optional[int] = None,
    base_ms: Optional[float] = None,
    max_ms: Optional[float] = None,
    retry_on: Optional[Callable[[BaseException], bool]] = None,
    sleep: Optional[Callable[[float], Awaitable[None]]] = None,
) -> T:
    """
    Call ``fn`` until success or retries exhausted.

    ``max_retries`` is the number of *retries* after the first attempt
    (default ALIBI_CP_MAX_RETRIES=3 → up to 4 attempts).
    """
    retries = (
        max_retries
        if max_retries is not None
        else env_int("ALIBI_CP_MAX_RETRIES", 3)
    )
    sleeper = sleep or asyncio.sleep
    last: Optional[BaseException] = None
    for attempt in range(retries + 1):
        try:
            return await fn()
        except BaseException as exc:  # noqa: BLE001 — caller filters via retry_on
            last = exc
            if retry_on is not None and not retry_on(exc):
                raise
            if attempt >= retries:
                raise
            delay_ms = compute_backoff_ms(attempt, base_ms=base_ms, max_ms=max_ms)
            await sleeper(delay_ms / 1000.0)
    assert last is not None
    raise last
