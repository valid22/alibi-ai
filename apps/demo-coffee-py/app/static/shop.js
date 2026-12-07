/**
 * Corner Cup — browser client for the demo coffee API.
 * Reads session/sandbox from query or localStorage; stamps fail-closed headers on fetch.
 */
(() => {
  const STORAGE_KEY = "alibi-coffee-sandbox";

  /** @type {{ sessionId: string, sandboxId: string }} */
  const ctx = loadContext();

  const pill = document.getElementById("sandbox-pill");
  const menuGrid = document.getElementById("menu-grid");
  const ticketEl = document.getElementById("ticket");
  const ticketMeta = document.getElementById("ticket-meta");
  const statusLine = document.getElementById("status-line");
  const tipInput = document.getElementById("tip-cents");
  const payBtn = document.getElementById("pay-order");
  const refreshBtn = document.getElementById("refresh-menu");

  /** @type {{ id: string, drinkId: string, qty: number, status: string, totalCents?: number } | null} */
  let openOrder = null;

  function loadContext() {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = {
      sessionId: params.get("sessionId") || "",
      sandboxId: params.get("sandboxId") || "",
    };
    let stored = { sessionId: "", sandboxId: "" };
    try {
      stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {};
    } catch {
      /* ignore */
    }
    const next = {
      sessionId: fromQuery.sessionId || stored.sessionId || "",
      sandboxId: fromQuery.sandboxId || stored.sandboxId || "",
    };
    if (fromQuery.sessionId || fromQuery.sandboxId) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      // Clean query from the address bar without reload.
      const clean = new URL(window.location.href);
      clean.searchParams.delete("sessionId");
      clean.searchParams.delete("sandboxId");
      window.history.replaceState({}, "", clean.pathname + clean.hash);
    }
    return next;
  }

  function paintPill() {
    if (!pill) return;
    if (ctx.sessionId && ctx.sandboxId) {
      pill.classList.remove("missing");
      pill.innerHTML = `Recording · session <code>${esc(
        ctx.sessionId.slice(0, 8),
      )}</code> · sandbox <code>${esc(ctx.sandboxId.slice(0, 8))}</code>`;
    } else {
      pill.classList.add("missing");
      pill.textContent =
        "No sandbox yet — open this shop from Record → Start in the control plane.";
    }
  }

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function money(cents) {
    return `$${(Number(cents) / 100).toFixed(2)}`;
  }

  function setStatus(msg, kind) {
    if (!statusLine) return;
    statusLine.textContent = msg || "";
    statusLine.className = "status-line" + (kind ? ` ${kind}` : "");
  }

  function headers() {
    /** @type {Record<string, string>} */
    const h = { "content-type": "application/json", accept: "application/json" };
    if (ctx.sessionId && ctx.sandboxId) {
      h["x-alibi-sandbox"] = "1";
      h["x-alibi-session-id"] = ctx.sessionId;
      h["x-alibi-sandbox-id"] = ctx.sandboxId;
    }
    return h;
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: { ...headers(), ...(opts.headers || {}) },
    });
    const text = await res.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { raw: text };
    }
    if (!res.ok) {
      const err =
        (body && (body.error || body.detail)) ||
        `HTTP ${res.status}`;
      throw new Error(typeof err === "string" ? err : JSON.stringify(err));
    }
    return body;
  }

  function blurb(id) {
    if (id === "latte") return "Junnu’s everyday — silky milk, soft crema.";
    if (id === "espresso") return "Laddu’s double — short, sharp, no nonsense.";
    if (id === "drip") return "House drip for the long shift.";
    return "Fresh on the bar.";
  }

  function renderMenu(items) {
    if (!menuGrid) return;
    if (!items?.length) {
      menuGrid.innerHTML =
        "<p class=\"section-lede\">Menu is empty — seed the demo or check the sandbox.</p>";
      return;
    }
    menuGrid.innerHTML = items
      .map(
        (item) => `<article class="drink" data-drink="${esc(item.id)}">
          <div class="drink-top">
            <h3>${esc(item.name)}</h3>
            <span class="price">${money(item.priceCents)}</span>
          </div>
          <p>${esc(blurb(item.id))}</p>
          <div class="drink-actions">
            <input class="qty" type="number" min="1" max="20" value="1" aria-label="Quantity for ${esc(
              item.name,
            )}" />
            <button class="btn btn-order" type="button" data-order="${esc(
              item.id,
            )}">Place order</button>
          </div>
        </article>`,
      )
      .join("");
  }

  function showTicket(order) {
    openOrder = order;
    if (!ticketEl || !ticketMeta) return;
    ticketEl.classList.add("visible");
    const total =
      order.totalCents != null
        ? money(order.totalCents)
        : order.amountCents != null
          ? money(order.amountCents)
          : "—";
    ticketMeta.textContent = `${order.qty}× ${order.drinkId} · ${order.id} · ${order.status} · ${total}`;
    if (payBtn) payBtn.disabled = order.status === "paid";
  }

  async function loadMenu() {
    setStatus("");
    try {
      if (!ctx.sessionId || !ctx.sandboxId) {
        throw new Error(
          "sandbox header required — start a Record session and reopen this shop",
        );
      }
      const data = await api("/menu");
      renderMenu(data.items || []);
      setStatus("Menu loaded.", "ok");
    } catch (err) {
      renderMenu([]);
      setStatus(String(err.message || err), "error");
    }
  }

  async function placeOrder(drinkId, qty) {
    setStatus("Placing order…");
    try {
      const order = await api("/orders", {
        method: "POST",
        body: JSON.stringify({ drinkId, qty }),
      });
      showTicket(order);
      setStatus(`Order ${order.id} is open.`, "ok");
      ticketEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      setStatus(String(err.message || err), "error");
    }
  }

  async function payOrder() {
    if (!openOrder || openOrder.status === "paid") return;
    const tipCents = Number(tipInput?.value || 0);
    setStatus("Capturing payment…");
    try {
      const paid = await api(`/orders/${encodeURIComponent(openOrder.id)}/pay`, {
        method: "POST",
        body: JSON.stringify({ tipCents }),
      });
      showTicket(paid);
      setStatus(`Paid ${money(paid.amountCents)} · ${paid.paymentId}`, "ok");
    } catch (err) {
      setStatus(String(err.message || err), "error");
    }
  }

  menuGrid?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-order]");
    if (!btn) return;
    const drinkId = btn.getAttribute("data-order");
    const card = btn.closest(".drink");
    const qtyInput = card?.querySelector(".qty");
    const qty = Math.max(1, Math.min(20, Number(qtyInput?.value || 1)));
    void placeOrder(drinkId, qty);
  });

  refreshBtn?.addEventListener("click", () => void loadMenu());
  payBtn?.addEventListener("click", () => void payOrder());

  paintPill();
  void loadMenu();
})();
