/**
 * Demo “coffee shop” sample API — happy-path target for record → verify-live.
 * In-memory menu/orders for now; SQL/Redis plugins are registered but stubbed.
 */

import express from "express";
import { alibi } from "@alibi/sdk-node";
import { createPostgresPlugin } from "@alibi/plugin-sql";
import { createRedisPlugin } from "@alibi/plugin-redis";

alibi.init({
  project: process.env.ALIBI_PROJECT_ID ?? "demo-coffee",
  plugins: [
    createPostgresPlugin({ connectionString: process.env.DATABASE_URL }),
    createRedisPlugin({ url: process.env.REDIS_URL }),
  ],
});

const app = express();
app.use(express.json());
app.use(alibi.middleware());

type Drink = { id: string; name: string; priceCents: number };
type Order = {
  id: string;
  drinkId: string;
  qty: number;
  status: "open" | "paid";
};

const menu: Drink[] = [
  { id: "latte", name: "Latte", priceCents: 450 },
  { id: "espresso", name: "Espresso", priceCents: 300 },
  { id: "drip", name: "House Drip", priceCents: 250 },
];

const orders = new Map<string, Order>();
let orderSeq = 1;

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "demo-coffee", mode: alibi.getMode() });
});

app.get("/menu", (_req, res) => {
  res.json({ items: menu });
});

app.post("/orders", (req, res) => {
  const drinkId = String(req.body?.drinkId ?? "");
  const qty = Number(req.body?.qty ?? 1);
  const drink = menu.find((d) => d.id === drinkId);
  if (!drink || qty < 1) {
    res.status(400).json({ error: "invalid drinkId or qty" });
    return;
  }
  const order: Order = {
    id: `ord_${orderSeq++}`,
    drinkId,
    qty,
    status: "open",
  };
  orders.set(order.id, order);
  // TODO: persist via SQL plugin observe path; cache via Redis
  res.status(201).json(order);
});

app.post("/orders/:id/pay", (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) {
    res.status(404).json({ error: "order not found" });
    return;
  }
  order.status = "paid";
  res.json(order);
});

app.get("/orders/:id", (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) {
    res.status(404).json({ error: "order not found" });
    return;
  }
  res.json(order);
});

const port = Number(process.env.DEMO_PORT ?? 4200);

if (process.env.NODE_ENV !== "test") {
  app.listen(port, () => {
    console.log(`Demo coffee shop http://127.0.0.1:${port} (ALIBI_MODE=${alibi.getMode()})`);
  });
}

export { app };
