"""
Alibi demo — FastAPI coffee shop with real Postgres + Redis side effects.

Website (public, no sandbox header):
  GET  /                  Corner Cup shop UI
  GET  /static/*          CSS / JS

API (fail-closed in record/verify — requires x-alibi-sandbox):
  GET  /health
  GET  /menu
  POST /orders            { drinkId, qty }
  GET  /orders/{id}
  POST /orders/{id}/pay
  POST /admin/seed        seed menu into SQL + Redis (sandbox)
  POST /admin/capture-baseline
"""

from __future__ import annotations

import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from alibi_sdk import (
    alibi,
    create_postgres_plugin,
    create_redis_plugin,
    suspend_observations,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"

DATABASE_URL = os.environ.get(
    "DATABASE_URL",
    "postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox",
)
REDIS_URL = os.environ.get("REDIS_URL", "redis://127.0.0.1:6379/1")
SCHEMA = os.environ.get("ALIBI_SQL_SCHEMA", "alibi_sandbox")
REDIS_PREFIX = os.environ.get("ALIBI_REDIS_PREFIX", "alibi:")
REDIS_DB = int(os.environ.get("ALIBI_REDIS_DB", "1"))

sql = create_postgres_plugin(
    connection_string=DATABASE_URL,
    schema=SCHEMA,
)
redis = create_redis_plugin(
    url=REDIS_URL,
    prefix=REDIS_PREFIX,
    db=REDIS_DB,
)

alibi.init(
    project=os.environ.get("ALIBI_PROJECT_ID", "demo-coffee"),
    plugins=[sql, redis],
    control_plane_url=os.environ.get(
        "ALIBI_CONTROL_PLANE_URL", "http://127.0.0.1:4100"
    ),
    # Shop HTML/CSS/JS are public; /menu|/orders|/pay stay fail-closed.
    public_paths=("/", "/static"),
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await sql.connect()
    await redis.connect()
    await seed_menu(force=False)
    yield
    await redis.close()
    await sql.close()


app = FastAPI(title="Corner Cup — Alibi demo", lifespan=lifespan)
app.middleware("http")(alibi.middleware)
if STATIC_DIR.is_dir():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/")
async def shop_home() -> FileResponse:
    """Corner Cup website — open from Record Start with session/sandbox query."""
    index = STATIC_DIR / "index.html"
    if not index.is_file():
        raise HTTPException(status_code=404, detail="shop UI missing")
    return FileResponse(index, media_type="text/html; charset=utf-8")


class OrderIn(BaseModel):
    drinkId: str
    qty: int = Field(default=1, ge=1, le=20)


class PayIn(BaseModel):
    tipCents: int = Field(default=0, ge=0)


async def next_id(kind: str) -> str:
    """Deterministic sandbox ids via Redis counter (survives baseline restore)."""
    client = await redis.connect()
    full = redis._key(f"seq:{kind}")
    n = await client.incr(full)
    return f"{kind}_{n}"


def _menu_cached(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {"id": r["id"], "name": r["name"], "priceCents": r["price_cents"]}
        for r in rows
    ]


async def seed_menu(*, force: bool = False) -> list[dict[str, Any]]:
    """Seed menu into the *active* sandbox schema/prefix (ALS binding)."""
    existing = await sql.fetch("SELECT id, name, price_cents FROM menu_items ORDER BY id")
    if existing and not force:
        # Keep Redis menu cache warm — never leave an empty list sticky.
        cached = _menu_cached(existing)
        if cached:
            await redis.set("menu:v1", cached)
        # Ensure counters exist
        client = await redis.connect()
        if await client.get(redis._key("seq:ord")) is None:
            await client.set(redis._key("seq:ord"), "0")
        if await client.get(redis._key("seq:pay")) is None:
            await client.set(redis._key("seq:pay"), "0")
        return cached

    items = [
        {"id": "latte", "name": "Latte", "price_cents": 450},
        {"id": "espresso", "name": "Espresso", "price_cents": 300},
        {"id": "drip", "name": "House Drip", "price_cents": 250},
    ]
    if force:
        # Reset only this sandbox's cached orders before reusing order IDs.
        cache = await redis.connect()
        prefix = redis._key("order:ord_")
        stale = [key async for key in cache.scan_iter(match=prefix + "*")
                 if (key.decode() if isinstance(key, bytes) else key).startswith(prefix)]
        if stale:
            await cache.delete(*stale)
        await sql.execute("TRUNCATE TABLE payments CASCADE")
        await sql.execute("TRUNCATE TABLE orders CASCADE")
        await sql.execute("TRUNCATE TABLE menu_items CASCADE")

    for item in items:
        await sql.execute(
            "INSERT INTO menu_items (id, name, price_cents) VALUES ($1, $2, $3) "
            "ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, "
            "price_cents = EXCLUDED.price_cents",
            item["id"],
            item["name"],
            item["price_cents"],
        )
    cached = [
        {"id": i["id"], "name": i["name"], "priceCents": i["price_cents"]} for i in items
    ]
    await redis.set("menu:v1", cached)
    client = await redis.connect()
    await client.set(redis._key("seq:ord"), "0")
    await client.set(redis._key("seq:pay"), "0")
    return cached


async def ensure_menu_for_sandbox() -> list[dict[str, Any]]:
    """
    Guarantee the active sandbox has menu rows + a non-empty Redis cache.

    Runs with observations suspended so Record → GET /menu does not capture
    seed INSERTs (verify-live restores the baseline menu and must match).
    """
    with suspend_observations():
        cached = await redis.get("menu:v1")
        if isinstance(cached, list) and len(cached) > 0:
            return cached
        # Treat [] / missing as a miss — empty must never stick across a fixed seed.
        return await seed_menu(force=False)


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "demo-coffee-py",
        "mode": alibi.get_mode(),
        "schema": SCHEMA,
        "redisPrefix": REDIS_PREFIX,
        "redisDb": REDIS_DB,
    }


# Note: per-request `x-alibi-mode: verify` (with sandbox header) overrides
# process ALIBI_MODE so control-plane verify-live can drive diffs without restart.


@app.get("/menu")
async def menu() -> dict[str, Any]:
    # Warm-pool / Record sandboxes have schema but no rows until seeded.
    # Auto-seed quietly, then read under observation so verify matches.
    await ensure_menu_for_sandbox()
    items = await redis.get("menu:v1")
    if not isinstance(items, list) or len(items) == 0:
        # Defensive: never cache or return a sticky empty menu.
        items = await ensure_menu_for_sandbox()
    return {"items": items if isinstance(items, list) else []}


@app.post("/orders", status_code=201)
async def create_order(body: OrderIn) -> dict[str, Any]:
    drink = await sql.fetchrow(
        "SELECT id, name, price_cents FROM menu_items WHERE id = $1", body.drinkId
    )
    if not drink:
        raise HTTPException(status_code=400, detail="invalid drinkId")
    order_id = await next_id("ord")
    await sql.execute(
        "INSERT INTO orders (id, drink_id, qty, status) VALUES ($1, $2, $3, $4)",
        order_id,
        body.drinkId,
        body.qty,
        "open",
    )
    order = {
        "id": order_id,
        "drinkId": body.drinkId,
        "qty": body.qty,
        "status": "open",
        "unitPriceCents": drink["price_cents"],
        "totalCents": drink["price_cents"] * body.qty,
    }
    await redis.set(f"order:{order_id}", {
        "status": "open",
        "drinkId": body.drinkId,
        "qty": body.qty,
    })
    return order


@app.get("/orders/{order_id}")
async def get_order(order_id: str) -> dict[str, Any]:
    row = await sql.fetchrow(
        "SELECT id, drink_id, qty, status FROM orders WHERE id = $1", order_id
    )
    if not row:
        raise HTTPException(status_code=404, detail="order not found")
    cached = await redis.get(f"order:{order_id}")
    return {
        "id": row["id"],
        "drinkId": row["drink_id"],
        "qty": row["qty"],
        "status": row["status"],
        "cache": cached,
    }


@app.post("/orders/{order_id}/pay")
async def pay_order(order_id: str, body: PayIn = PayIn()) -> dict[str, Any]:
    row = await sql.fetchrow(
        "SELECT id, drink_id, qty, status FROM orders WHERE id = $1", order_id
    )
    if not row:
        raise HTTPException(status_code=404, detail="order not found")
    if row["status"] == "paid":
        raise HTTPException(status_code=409, detail="already paid")

    drink = await sql.fetchrow(
        "SELECT price_cents FROM menu_items WHERE id = $1", row["drink_id"]
    )
    amount = int(drink["price_cents"]) * int(row["qty"]) + int(body.tipCents)
    payment_id = await next_id("pay")

    await sql.execute(
        "UPDATE orders SET status = $2 WHERE id = $1",
        order_id,
        "paid",
    )
    await sql.execute(
        "INSERT INTO payments (id, order_id, amount_cents, status) "
        "VALUES ($1, $2, $3, $4)",
        payment_id,
        order_id,
        amount,
        "captured",
    )
    await redis.set(
        f"order:{order_id}",
        {
            "status": "paid",
            "drinkId": row["drink_id"],
            "qty": row["qty"],
            "paymentId": payment_id,
            "amountCents": amount,
        },
    )
    return {
        "id": order_id,
        "drinkId": row["drink_id"],
        "qty": row["qty"],
        "status": "paid",
        "paymentId": payment_id,
        "amountCents": amount,
    }


@app.post("/admin/seed")
async def admin_seed(force: bool = True) -> dict[str, Any]:
    items = await seed_menu(force=force)
    return {"ok": True, "items": items}


@app.post("/admin/capture-baseline")
async def admin_capture_baseline(
    request: Request, label: Optional[str] = None
) -> dict[str, Any]:
    handles = await alibi.capture_baseline(label=label or "demo seed")
    return {
        "ok": True,
        "plugins": {name: {"ref": h.ref} for name, h in handles.items()},
    }
