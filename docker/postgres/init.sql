-- Sandbox isolation: dedicated schema inside alibi_sandbox database.
CREATE SCHEMA IF NOT EXISTS alibi_sandbox;

CREATE TABLE IF NOT EXISTS alibi_sandbox.menu_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price_cents INT NOT NULL
);

CREATE TABLE IF NOT EXISTS alibi_sandbox.orders (
  id TEXT PRIMARY KEY,
  drink_id TEXT NOT NULL,
  qty INT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS alibi_sandbox.payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES alibi_sandbox.orders(id),
  amount_cents INT NOT NULL,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO alibi_sandbox.menu_items (id, name, price_cents) VALUES
  ('latte', 'Latte', 450),
  ('espresso', 'Espresso', 300),
  ('drip', 'House Drip', 250)
ON CONFLICT (id) DO NOTHING;
