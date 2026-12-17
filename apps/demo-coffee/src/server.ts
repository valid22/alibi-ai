/**
 * Demo “coffee shop” sample API — Express + real Postgres/Redis via Alibi plugins.
 *
 * Endpoints:
 *   GET  /health
 *   GET  /menu
 *   POST /orders            { drinkId, qty }
 *   GET  /orders/:id
 *   POST /orders/:id/pay
 *   POST /admin/seed
 *   POST /admin/capture-baseline
 */

import express from "express";
import {
  alibi,
  getSandboxBinding,
  suspendObservationsAsync,
} from "@alibi/sdk-node";
import { createPostgresPlugin } from "@alibi/plugin-sql";
import { createRedisPlugin } from "@alibi/plugin-redis";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgres://alibi:alibi@127.0.0.1:5432/alibi_sandbox";
const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379/1";
const SCHEMA = process.env.ALIBI_SQL_SCHEMA ?? "alibi_sandbox";
const REDIS_PREFIX = process.env.ALIBI_REDIS_PREFIX ?? "alibi:";
const REDIS_DB = Number(process.env.ALIBI_REDIS_DB ?? "1");

const sql = createPostgresPlugin({
  connectionString: DATABASE_URL,
  schema: SCHEMA,
});
const redis = createRedisPlugin({
  url: REDIS_URL,
  prefix: REDIS_PREFIX,
  db: REDIS_DB,
});

alibi.init({
  project: process.env.ALIBI_PROJECT_ID ?? "demo-coffee",
  plugins: [sql, redis],
  controlPlaneUrl:
    process.env.ALIBI_CONTROL_PLANE_URL ?? "http://127.0.0.1:4100",
});

const app = express();
app.use(express.json());
app.use(alibi.middleware());

async function nextId(kind: string): Promise<string> {
  const client = await redis.connect();
  const full = redis.key(`seq:${kind}`);
  const n = await client.incr(full);
  return `${kind}_${n}`;
}

type MenuItem = { id: string; name: string; priceCents: number };

async function seedMenu(force = false): Promise<MenuItem[]> {
  /** Seed into the *active* sandbox schema/prefix (ALS binding). */
  const existing = await sql.fetch(
    "SELECT id, name, price_cents FROM menu_items ORDER BY id",
  );
  if (existing.length && !force) {
    const cached = existing.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      priceCents: Number(r.price_cents),
    }));
    // Never leave an empty list sticky in Redis.
    if (cached.length) {
      await redis.set("menu:v1", cached);
    }
    const client = await redis.connect();
    if ((await client.get(redis.key("seq:ord"))) == null) {
      await client.set(redis.key("seq:ord"), "0");
    }
    if ((await client.get(redis.key("seq:pay"))) == null) {
      await client.set(redis.key("seq:pay"), "0");
    }
    return cached;
  }

  const items = [
    { id: "latte", name: "Latte", price_cents: 450 },
    { id: "espresso", name: "Espresso", price_cents: 300 },
    { id: "drip", name: "House Drip", price_cents: 250 },
  ];
  if (force) {
    // Reset order cache alongside the tables before reusing order IDs.
    const cache = await redis.connect();
    const prefix = redis.key("order:ord_");
    const stale: string[] = [];
    for await (const key of cache.scanIterator({ MATCH: prefix + "*" })) {
      if (String(key).startsWith(prefix)) stale.push(String(key));
    }
    if (stale.length) await cache.del(stale);
    await sql.execute("TRUNCATE TABLE payments CASCADE");
    await sql.execute("TRUNCATE TABLE orders CASCADE");
    await sql.execute("TRUNCATE TABLE menu_items CASCADE");
  }
  for (const item of items) {
    await sql.execute(
      "INSERT INTO menu_items (id, name, price_cents) VALUES ($1, $2, $3) " +
        "ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, " +
        "price_cents = EXCLUDED.price_cents",
      item.id,
      item.name,
      item.price_cents,
    );
  }
  const cached = items.map((i) => ({
    id: i.id,
    name: i.name,
    priceCents: i.price_cents,
  }));
  await redis.set("menu:v1", cached);
  const client = await redis.connect();
  await client.set(redis.key("seq:ord"), "0");
  await client.set(redis.key("seq:pay"), "0");
  return cached;
}

function isNonEmptyMenu(value: unknown): value is MenuItem[] {
  return Array.isArray(value) && value.length > 0;
}

async function ensureMenuForSandbox(): Promise<MenuItem[]> {
  /**
   * Guarantee the active sandbox has menu rows + a non-empty Redis cache.
   * Observations suspended so Record → GET /menu does not capture seed INSERTs.
   */
  return suspendObservationsAsync(async () => {
    const cached = await redis.get("menu:v1");
    if (isNonEmptyMenu(cached)) return cached;
    // Treat [] / missing as a miss — empty must never stick across a fixed seed.
    return seedMenu(false);
  });
}

app.get("/health", (_req, res) => {
  const binding = getSandboxBinding();
  res.json({
    ok: true,
    service: "demo-coffee",
    mode: alibi.getMode(_req),
    schema: binding?.sqlSchema ?? SCHEMA,
    redisPrefix: binding?.redisPrefix ?? REDIS_PREFIX,
    redisDb: binding?.redisDb ?? REDIS_DB,
  });
});

app.get("/menu", async (_req, res, next) => {
  try {
    // Warm-pool / Record sandboxes have schema but no rows until seeded.
    // Auto-seed quietly, then read under observation so verify matches.
    await ensureMenuForSandbox();
    let items = (await redis.get("menu:v1")) as MenuItem[] | null;
    // JS treats [] as truthy — never return/stick an empty cached menu.
    if (!isNonEmptyMenu(items)) {
      items = await ensureMenuForSandbox();
    }
    res.json({ items: isNonEmptyMenu(items) ? items : [] });
  } catch (err) {
    next(err);
  }
});

app.post("/orders", async (req, res, next) => {
  try {
    const drinkId = String(req.body?.drinkId ?? "");
    const qty = Number(req.body?.qty ?? 1);
    if (!drinkId || qty < 1 || qty > 20) {
      res.status(400).json({ error: "invalid drinkId or qty" });
      return;
    }
    const drink = await sql.fetchrow(
      "SELECT id, name, price_cents FROM menu_items WHERE id = $1",
      drinkId,
    );
    if (!drink) {
      res.status(400).json({ error: "invalid drinkId" });
      return;
    }
    const orderId = await nextId("ord");
    await sql.execute(
      "INSERT INTO orders (id, drink_id, qty, status) VALUES ($1, $2, $3, $4)",
      orderId,
      drinkId,
      qty,
      "open",
    );
    const order = {
      id: orderId,
      drinkId,
      qty,
      status: "open",
      unitPriceCents: Number(drink.price_cents),
      totalCents: Number(drink.price_cents) * qty,
    };
    await redis.set(`order:${orderId}`, {
      status: "open",
      drinkId,
      qty,
    });
    res.status(201).json(order);
  } catch (err) {
    next(err);
  }
});

app.get("/orders/:id", async (req, res, next) => {
  try {
    const orderId = req.params.id;
    const row = await sql.fetchrow(
      "SELECT id, drink_id, qty, status FROM orders WHERE id = $1",
      orderId,
    );
    if (!row) {
      res.status(404).json({ error: "order not found" });
      return;
    }
    const cached = await redis.get(`order:${orderId}`);
    res.json({
      id: row.id,
      drinkId: row.drink_id,
      qty: row.qty,
      status: row.status,
      cache: cached,
    });
  } catch (err) {
    next(err);
  }
});

app.post("/orders/:id/pay", async (req, res, next) => {
  try {
    const orderId = req.params.id;
    const tipCents = Number(req.body?.tipCents ?? 0);
    const row = await sql.fetchrow(
      "SELECT id, drink_id, qty, status FROM orders WHERE id = $1",
      orderId,
    );
    if (!row) {
      res.status(404).json({ error: "order not found" });
      return;
    }
    if (row.status === "paid") {
      res.status(409).json({ error: "already paid" });
      return;
    }
    const drink = await sql.fetchrow(
      "SELECT price_cents FROM menu_items WHERE id = $1",
      row.drink_id,
    );
    const amount =
      Number(drink?.price_cents ?? 0) * Number(row.qty) + tipCents;
    const paymentId = await nextId("pay");
    await sql.execute("UPDATE orders SET status = $2 WHERE id = $1", orderId, "paid");
    await sql.execute(
      "INSERT INTO payments (id, order_id, amount_cents, status) VALUES ($1, $2, $3, $4)",
      paymentId,
      orderId,
      amount,
      "captured",
    );
    await redis.set(`order:${orderId}`, {
      status: "paid",
      drinkId: row.drink_id,
      qty: row.qty,
      paymentId,
      amountCents: amount,
    });
    res.json({
      id: orderId,
      drinkId: row.drink_id,
      qty: row.qty,
      status: "paid",
      paymentId,
      amountCents: amount,
    });
  } catch (err) {
    next(err);
  }
});

app.post("/admin/seed", async (req, res, next) => {
  try {
    const force = req.query.force !== "false";
    const items = await seedMenu(force);
    res.json({ ok: true, items });
  } catch (err) {
    next(err);
  }
});

app.post("/admin/capture-baseline", async (req, res, next) => {
  try {
    const label =
      typeof req.body?.label === "string" ? req.body.label : "demo seed";
    const handles = await alibi.captureBaseline({ label });
    res.json({
      ok: true,
      plugins: Object.fromEntries(
        Object.entries(handles).map(([name, h]) => [name, { ref: h.ref }]),
      ),
    });
  } catch (err) {
    next(err);
  }
});

const port = Number(process.env.DEMO_PORT ?? 4200);

async function boot(): Promise<void> {
  await sql.connect();
  await redis.connect();
  await seedMenu(false);
  if (process.env.NODE_ENV !== "test") {
    app.listen(port, () => {
      console.log(
        `Demo coffee shop http://127.0.0.1:${port} (ALIBI_MODE=${alibi.getMode()})`,
      );
    });
  }
}

if (process.env.NODE_ENV !== "test") {
  void boot().catch((err) => {
    console.error("demo-coffee failed to start", err);
    process.exit(1);
  });
}

export { app, sql, redis, seedMenu, alibi };
