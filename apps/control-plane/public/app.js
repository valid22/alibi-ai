/**
 * Alibi control-plane — UX v3
 * Case-first · tabular SQL/Redis · visual diffs · approve all / per-item
 */
(() => {
  const PROJECT_ID = "demo-coffee";
  const appEl = document.getElementById("app");
  const navEl = document.getElementById("nav");
  const crumbEl = document.getElementById("crumbs");
  const ctxEl = document.getElementById("project-ctx");

  const DEMO_ACTORS = [
    { name: "Junnu", apiKey: "junnu-key-demo" },
    { name: "Laddu", apiKey: "laddu-key-demo" },
    { name: "Viewer", apiKey: "viewer-key-demo" },
  ];

  /** @type {{ actor: string, apiKey: string }} */
  let authState = loadAuth();
  /** @type {string} */
  let demoTargetUrl = "http://127.0.0.1:4200";
  /** Browser-facing Corner Cup shop URL (may differ from compose-internal verify target). */
  /** @type {string} */
  let demoShopUrl = "http://127.0.0.1:4200";

  function loadAuth() {
    try {
      const raw = localStorage.getItem("alibi-auth");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.apiKey && parsed?.actor) return parsed;
      }
    } catch {
      /* ignore */
    }
    return { actor: "Junnu", apiKey: "junnu-key-demo" };
  }

  function saveAuth(next) {
    authState = next;
    localStorage.setItem("alibi-auth", JSON.stringify(next));
  }

  /** @type {{ sessionId: string | null, sandboxId: string | null, sandbox: any, poll: number | null, lastSteps: any[], suiteId: string | null, caseId: string | null, mode: 'new' | 'rerecord', recorder: string }} */
  const recordState = {
    sessionId: null,
    sandboxId: null,
    sandbox: null,
    poll: null,
    lastSteps: [],
    suiteId: null,
    caseId: null,
    mode: "new",
    recorder: "Junnu",
  };

  /** @type {Map<string, 'pending' | 'approved' | 'rejected'>} */
  const approvals = loadApprovals();

  /** Staged approve/reject/reset actions — applied only on Confirm. */
  /** @type {Map<string, { to: 'pending' | 'approved' | 'rejected', label: string }>} */
  const approvalQueue = new Map();
  /** Floating approval bar: collapsed = compact "N staged"; expanded = list + Clear/Confirm. */
  let approvalQueueExpanded = false;

  /** Side-by-side field-pick payloads (innerHTML cannot host <script> JSON). */
  /** @type {Map<string, { left: any, right: any, leftLabel: string, rightLabel: string, approveBaseKey: string | null }>} */
  const diffPayloads = new Map();
  let diffPayloadSeq = 0;

  const routes = [
    { id: "cases", href: "/", label: "Cases" },
    { id: "record", href: "/record", label: "Record" },
    { id: "baseline", href: "/baseline", label: "Baseline" },
    { id: "hosted", href: "/hosted", label: "Hosted" },
    { id: "runs", href: "/runs", label: "Runs" },
  ];

  function loadApprovals() {
    try {
      const raw = sessionStorage.getItem("alibi-approvals");
      return new Map(raw ? JSON.parse(raw) : []);
    } catch {
      return new Map();
    }
  }

  function saveApprovals() {
    sessionStorage.setItem("alibi-approvals", JSON.stringify([...approvals.entries()]));
  }

  function approvalKey(...parts) {
    return parts.join("::");
  }

  function getApproval(key) {
    return approvals.get(key) || "pending";
  }

  function setApproval(key, state) {
    approvals.set(key, state);
    saveApprovals();
  }

  function setMany(keys, state) {
    keys.forEach((k) => approvals.set(k, state));
    saveApprovals();
  }

  function shortKeyLabel(key) {
    const parts = String(key).split("::");
    // caseId :: stepId :: kind :: ...
    if (parts.length < 3) return key;
    const kind = parts[2];
    if (kind === "body") return `step ${parts[1].slice(0, 8)} · body`;
    if (kind === "mut") {
      return `mut #${parts[3]}${parts[4] === "field" ? ` · ${parts[5]}` : ""}`;
    }
    if (kind === "read") return `read #${parts[3]}`;
    if (kind === "assert") return `assert ${parts.slice(3).join(" ")}`;
    return parts.slice(2).join(" · ");
  }

  function actionVerb(to) {
    if (to === "approved") return "Approve";
    if (to === "rejected") return "Reject";
    return "Reset";
  }

  function chipGlyph(state) {
    if (state === "approved") return "OK";
    if (state === "rejected") return "NO";
    return "…";
  }

  function stageApproval(key, to, label) {
    if (!key || !to) return;
    const applied = getApproval(key);
    if (to === applied) {
      approvalQueue.delete(key);
    } else {
      approvalQueue.set(key, { to, label: label || shortKeyLabel(key) });
    }
    paintApprovalQueue();
    syncApproveRoot(key);
  }

  function stageMany(entries, to) {
    entries.forEach(({ key, label }) => {
      const applied = getApproval(key);
      if (to === applied) approvalQueue.delete(key);
      else approvalQueue.set(key, { to, label: label || shortKeyLabel(key) });
    });
    paintApprovalQueue();
    entries.forEach(({ key }) => syncApproveRoot(key));
  }

  function removeQueued(key) {
    approvalQueue.delete(key);
    paintApprovalQueue();
    syncApproveRoot(key);
  }

  function clearApprovalQueue() {
    const keys = [...approvalQueue.keys()];
    approvalQueue.clear();
    paintApprovalQueue();
    keys.forEach(syncApproveRoot);
  }

  function confirmApprovalQueue() {
    for (const [key, { to }] of approvalQueue) {
      approvals.set(key, to);
    }
    approvalQueue.clear();
    saveApprovals();
    paintApprovalQueue();
    render();
  }

  function syncApproveRoot(key) {
    document.querySelectorAll("[data-approve-root]").forEach((root) => {
      if (root.getAttribute("data-approve-root") !== key) return;
      const applied = getApproval(key);
      const staged = approvalQueue.get(key);
      const shown = staged ? staged.to : applied;
      root.classList.toggle("is-staged", Boolean(staged));
      root.classList.toggle("is-open", false);
      const toggle = root.querySelector("[data-approve-toggle]");
      if (toggle) {
        toggle.className = `approve-toggle state-chip state-${shown}${staged ? " staged" : ""}`;
        toggle.setAttribute("aria-expanded", "false");
        toggle.setAttribute(
          "title",
          staged
            ? `Queued: ${actionVerb(staged.to)} (applied: ${applied})`
            : `Approval: ${applied} — click for actions`,
        );
        toggle.textContent = chipGlyph(shown) + (staged ? "·" : "");
      }
      const menu = root.querySelector(".approve-menu");
      if (menu) menu.hidden = true;
    });
  }

  function paintApprovalQueue() {
    let el = document.getElementById("approval-queue");
    if (!el) {
      el = document.createElement("aside");
      el.id = "approval-queue";
      el.className = "approval-queue";
      el.setAttribute("aria-live", "polite");
      document.body.appendChild(el);
      el.addEventListener("click", (e) => {
        const t = e.target.closest("[data-queue-action]");
        if (!t) return;
        e.preventDefault();
        const action = t.getAttribute("data-queue-action");
        if (action === "toggle") {
          approvalQueueExpanded = !approvalQueueExpanded;
          paintApprovalQueue();
        } else if (action === "confirm") confirmApprovalQueue();
        else if (action === "clear") clearApprovalQueue();
        else if (action === "remove") removeQueued(t.getAttribute("data-queue-key"));
      });
    }
    const n = approvalQueue.size;
    document.body.classList.toggle("has-approval-queue", n > 0);
    document.body.classList.toggle("approval-queue-expanded", n > 0 && approvalQueueExpanded);
    if (!n) {
      approvalQueueExpanded = false;
      el.hidden = true;
      el.classList.remove("is-expanded", "is-collapsed");
      el.innerHTML = "";
      return;
    }
    el.hidden = false;
    el.classList.toggle("is-expanded", approvalQueueExpanded);
    el.classList.toggle("is-collapsed", !approvalQueueExpanded);
    const summaryLabel = n === 1 ? "1 staged" : `${n} staged`;
    if (!approvalQueueExpanded) {
      el.innerHTML = `
      <div class="approval-queue-inner approval-queue-compact">
        <button type="button" class="approval-queue-summary" data-queue-action="toggle" aria-expanded="false" aria-controls="approval-queue-panel" title="Expand approval queue">
          <strong>Approval queue</strong>
          <span class="meta">${esc(summaryLabel)}</span>
          <span class="approval-queue-chevron" aria-hidden="true">▴</span>
        </button>
      </div>`;
      return;
    }
    const items = [...approvalQueue.entries()]
      .map(
        ([key, { to, label }]) => `
        <li class="queue-item" data-queue-key="${esc(key)}">
          <span class="queue-label" title="${esc(key)}">${esc(label)}</span>
          <span class="state-chip state-${to} queue-action-chip">${esc(actionVerb(to))}</span>
          <button type="button" class="btn-icon ghost" data-queue-action="remove" data-queue-key="${esc(key)}" aria-label="Remove from queue" title="Remove">×</button>
        </li>`,
      )
      .join("");
    el.innerHTML = `
      <div class="approval-queue-inner" id="approval-queue-panel">
        <div class="approval-queue-head">
          <button type="button" class="approval-queue-summary expanded" data-queue-action="toggle" aria-expanded="true" aria-controls="approval-queue-panel" title="Collapse approval queue">
            <strong>Approval queue</strong>
            <span class="meta">${esc(summaryLabel)}</span>
            <span class="approval-queue-chevron" aria-hidden="true">▾</span>
          </button>
        </div>
        <ul class="queue-list">${items}</ul>
        <div class="approval-queue-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-queue-action="clear">Clear</button>
          <button type="button" class="btn btn-primary btn-sm" data-queue-action="confirm">Confirm</button>
        </div>
      </div>`;
  }

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function pretty(v) {
    if (v === undefined) return "";
    if (v === null) return "null";
    if (typeof v === "string") return v;
    try {
      return JSON.stringify(v, null, 2);
    } catch {
      return String(v);
    }
  }

  function compact(v) {
    if (v === undefined || v === null) return "—";
    if (typeof v === "string") return v;
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }

  function isPlainObject(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function sameValue(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  /**
   * Structured JSON diff entries: { path, kind: same|add|del|chg, left, right }
   */
  function collectJsonDiff(left, right, path = "$", out = []) {
    if (sameValue(left, right)) {
      out.push({ path, kind: "same", left, right });
      return out;
    }
    if (left === undefined) {
      out.push({ path, kind: "add", left: undefined, right });
      return out;
    }
    if (right === undefined) {
      out.push({ path, kind: "del", left, right: undefined });
      return out;
    }
    if (Array.isArray(left) && Array.isArray(right)) {
      const n = Math.max(left.length, right.length);
      for (let i = 0; i < n; i++) {
        collectJsonDiff(left[i], right[i], `${path}[${i}]`, out);
      }
      return out;
    }
    if (isPlainObject(left) && isPlainObject(right)) {
      const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
      for (const k of [...keys].sort()) {
        const child = path === "$" ? k : `${path}.${k}`;
        if (!(k in left)) out.push({ path: child, kind: "add", left: undefined, right: right[k] });
        else if (!(k in right)) out.push({ path: child, kind: "del", left: left[k], right: undefined });
        else if (sameValue(left[k], right[k]))
          out.push({ path: child, kind: "same", left: left[k], right: right[k] });
        else if (
          (isPlainObject(left[k]) && isPlainObject(right[k])) ||
          (Array.isArray(left[k]) && Array.isArray(right[k]))
        ) {
          collectJsonDiff(left[k], right[k], child, out);
        } else {
          out.push({ path: child, kind: "chg", left: left[k], right: right[k] });
        }
      }
      return out;
    }
    out.push({ path, kind: "chg", left, right });
    return out;
  }

  /** LCS-based line diff for pretty JSON side-by-side highlighting. */
  function lineDiff(leftText, rightText) {
    const a = leftText ? leftText.split("\n") : [];
    const b = rightText ? rightText.split("\n") : [];
    const n = a.length;
    const m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const rows = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        rows.push({ kind: "same", left: a[i], right: b[j] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        rows.push({ kind: "del", left: a[i], right: "" });
        i++;
      } else {
        rows.push({ kind: "add", left: "", right: b[j] });
        j++;
      }
    }
    while (i < n) {
      rows.push({ kind: "del", left: a[i++], right: "" });
    }
    while (j < m) {
      rows.push({ kind: "add", left: "", right: b[j++] });
    }
    return rows;
  }

  /** Path kind for highlighting: exact match, or ancestor of a changed leaf. */
  function pathKind(path, entryByPath) {
    const hit = entryByPath.get(path);
    if (hit) return hit.kind;
    for (const [p, e] of entryByPath) {
      if (e.kind === "same") continue;
      if (p.startsWith(path + ".") || p.startsWith(path + "[")) return "chg";
    }
    return "same";
  }

  function jsonScalarHtml(v) {
    if (v === null) return `<span class="json-null">null</span>`;
    if (typeof v === "string") return `<span class="json-str">"${esc(v)}"</span>`;
    if (typeof v === "number" || typeof v === "boolean") {
      return `<span class="json-${typeof v}">${esc(String(v))}</span>`;
    }
    return `<span class="json-unk">${esc(String(v))}</span>`;
  }

  /**
   * Interactive pretty JSON — keys/values carry data-json-path for field pick.
   */
  function renderInteractiveJson(value, path, entryByPath, indent = 0) {
    const pad = "  ".repeat(indent);
    const padInner = "  ".repeat(indent + 1);
    const kind = pathKind(path, entryByPath);
    const tok = (p, inner, extra = "") =>
      `<button type="button" class="json-tok kind-${pathKind(p, entryByPath)}${extra}" data-json-path="${esc(p)}" title="Select field ${esc(p)}">${inner}</button>`;

    if (value === undefined) {
      return `<span class="json-missing kind-del">—</span>`;
    }
    if (value === null || typeof value !== "object") {
      return tok(path, jsonScalarHtml(value), ` kind-${kind}`);
    }
    if (Array.isArray(value)) {
      if (!value.length) return tok(path, `<span class="json-punct">[]</span>`, ` kind-${kind}`);
      const rows = value
        .map((item, i) => {
          const child = `${path}[${i}]`;
          return `${padInner}${tok(child, `<span class="json-idx">${i}</span>`, " is-key")}: ${renderInteractiveJson(item, child, entryByPath, indent + 1)}`;
        })
        .join(",\n");
      return `${tok(path, `<span class="json-punct">[</span>`, ` kind-${kind} is-open`)}\n${rows}\n${pad}${tok(path, `<span class="json-punct">]</span>`, ` kind-${kind} is-close`)}`;
    }
    const keys = Object.keys(value);
    if (!keys.length) return tok(path, `<span class="json-punct">{}</span>`, ` kind-${kind}`);
    const rows = keys
      .map((k) => {
        const child = path === "$" ? k : `${path}.${k}`;
        return `${padInner}${tok(child, `<span class="json-key">"${esc(k)}"</span>`, " is-key")}: ${renderInteractiveJson(value[k], child, entryByPath, indent + 1)}`;
      })
      .join(",\n");
    return `${tok(path, `<span class="json-punct">{</span>`, ` kind-${kind} is-open`)}\n${rows}\n${pad}${tok(path, `<span class="json-punct">}</span>`, ` kind-${kind} is-close`)}`;
  }

  function fieldPickHtml(entry, leftLabel, rightLabel, approveBaseKey) {
    if (!entry) {
      return `<p class="field-pick-hint">Click a key or value in the JSON to inspect that field.</p>`;
    }
    const mark =
      entry.kind === "add" ? "+" : entry.kind === "del" ? "−" : entry.kind === "chg" ? "~" : "=";
    const topField =
      entry.path === "$"
        ? null
        : entry.path.includes(".") || entry.path.includes("[")
          ? entry.path.split(/[.\[]/)[0]
          : entry.path;
    const approveKey =
      approveBaseKey && topField ? approvalKey(approveBaseKey, "field", topField) : null;
    return `
      <div class="field-pick-card diff-${entry.kind}" data-picked-path="${esc(entry.path)}">
        <div class="field-pick-meta">
          <span class="diff-mark">${mark}</span>
          <span class="mono path">${esc(entry.path)}</span>
          ${approveKey ? approveControls(approveKey, { inline: true, label: shortKeyLabel(approveKey) }) : ""}
          <button type="button" class="btn-icon ghost field-pick-clear" data-clear-field-pick aria-label="Clear selection" title="Clear">×</button>
        </div>
        <div class="field-pick-values">
          <div>
            <span class="diff-label">${esc(leftLabel)}</span>
            <pre class="code-block tight cell-before">${entry.left === undefined ? "—" : esc(pretty(entry.left) || "null")}</pre>
          </div>
          <div>
            <span class="diff-label">${esc(rightLabel)}</span>
            <pre class="code-block tight cell-after">${entry.right === undefined ? "—" : esc(pretty(entry.right) || "null")}</pre>
          </div>
        </div>
      </div>`;
  }

  function valueAtPath(root, path) {
    if (path === "$") return root;
    if (root === undefined || root === null) return undefined;
    const parts = [];
    String(path).replace(/([^[.\]]+)|\[(\d+)\]/g, (_, key, idx) => {
      parts.push(idx !== undefined ? Number(idx) : key);
      return "";
    });
    let cur = root;
    for (const p of parts) {
      if (cur == null) return undefined;
      cur = cur[p];
    }
    return cur;
  }

  function entryForPath(left, right, path, entryByPath) {
    if (entryByPath.has(path)) return entryByPath.get(path);
    const leftVal = path === "$" ? left : valueAtPath(left, path);
    const rightVal = path === "$" ? right : valueAtPath(right, path);
    let kind = "same";
    if (leftVal === undefined && rightVal !== undefined) kind = "add";
    else if (leftVal !== undefined && rightVal === undefined) kind = "del";
    else if (!sameValue(leftVal, rightVal)) kind = "chg";
    return { path, kind, left: leftVal, right: rightVal };
  }

  /**
   * Proper JSON diff: interactive side-by-side (click field → detail) + Field tab + Raw.
   * Full field table is never stacked under Side-by-side.
   */
  function visualDiff(left, right, leftLabel = "before", rightLabel = "after", opts = {}) {
    const leftEmpty = left === undefined || left === null || left === "";
    const rightEmpty = right === undefined || right === null || right === "";
    if (leftEmpty && rightEmpty) {
      return `<p class="detail-empty">Empty</p>`;
    }

    const allEntries = collectJsonDiff(left, right);
    const entryByPath = new Map(allEntries.map((e) => [e.path, e]));
    const entries = allEntries.filter((e) => e.kind !== "same" || e.path === "$");
    const changed = entries.filter((e) => e.kind !== "same");
    const leftText = pretty(left);
    const rightText = pretty(right);

    const pathTable =
      changed.length === 0 && sameValue(left, right)
        ? `<p class="detail-empty">No differences</p>`
        : `<div class="table-wrap">
            <table class="data-table json-diff-table">
              <thead><tr><th></th><th>Path</th><th>${esc(leftLabel)}</th><th>${esc(rightLabel)}</th></tr></thead>
              <tbody>
                ${(changed.length ? changed : entries)
                  .map((e) => {
                    const mark =
                      e.kind === "add" ? "+" : e.kind === "del" ? "−" : e.kind === "chg" ? "~" : "=";
                    return `<tr class="diff-${e.kind}">
                      <td class="diff-mark">${mark}</td>
                      <td class="mono path">${esc(e.path)}</td>
                      <td class="mono cell-before">${e.left === undefined ? "" : esc(compact(e.left))}</td>
                      <td class="mono cell-after">${e.right === undefined ? "" : esc(compact(e.right))}</td>
                    </tr>`;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>`;

    // Field table (with optional per-field approve) only lives in the Field diff tab —
    // never stacked under Side-by-side.
    const fieldTable = opts.approveBaseKey
      ? fieldDiffRows(left, right, opts.approveBaseKey)
      : "";
    const fieldsPane = fieldTable || pathTable;

    const diffId = `diff-${++diffPayloadSeq}`;
    diffPayloads.set(diffId, {
      left,
      right,
      leftLabel,
      rightLabel,
      approveBaseKey: opts.approveBaseKey || null,
    });

    const sideBySide = `
      <div class="diff-panel interactive-json">
        <div class="diff-head">
          <span>${esc(leftLabel)}</span>
          <span>${esc(rightLabel)}</span>
        </div>
        <div class="diff-body json-pair">
          <div class="json-tree left" aria-label="${esc(leftLabel)}">${
            leftEmpty
              ? `<span class="json-missing">—</span>`
              : renderInteractiveJson(left, "$", entryByPath)
          }</div>
          <div class="json-tree right" aria-label="${esc(rightLabel)}">${
            rightEmpty
              ? `<span class="json-missing">—</span>`
              : renderInteractiveJson(right, "$", entryByPath)
          }</div>
        </div>
        <div class="field-pick" data-field-pick>
          <p class="field-pick-hint">Click a key or value in the JSON to inspect that field.</p>
        </div>
      </div>`;

    return `
      <div class="json-diff" data-has-field-pick="1" data-diff-id="${esc(diffId)}">
        <div class="json-diff-tabs" role="tablist">
          <button type="button" class="diff-tab active" data-diff-tab="side">Side-by-side</button>
          <button type="button" class="diff-tab" data-diff-tab="fields">Field diff</button>
          <button type="button" class="diff-tab" data-diff-tab="raw">Raw JSON</button>
        </div>
        <div class="diff-pane active" data-diff-pane="side">${sideBySide}</div>
        <div class="diff-pane" data-diff-pane="fields">${fieldsPane}</div>
        <div class="diff-pane" data-diff-pane="raw">
          <div class="obs-diff raw-dumps">
            <div><span class="diff-label">${esc(leftLabel)}</span><pre class="code-block">${esc(leftText || "null")}</pre></div>
            <div><span class="diff-label">${esc(rightLabel)}</span><pre class="code-block">${esc(rightText || "null")}</pre></div>
          </div>
        </div>
      </div>`;
  }

  function fieldDiffRows(before, after, baseKey) {
    const b = before && typeof before === "object" && !Array.isArray(before) ? before : null;
    const a = after && typeof after === "object" && !Array.isArray(after) ? after : null;
    if (!b && !a) return "";
    const keys = new Set([
      ...Object.keys(b || {}),
      ...Object.keys(a || {}),
    ]);
    if (!keys.size) return "";
    return `
      <table class="data-table field-table">
        <thead><tr><th>Field</th><th>Before</th><th>After</th><th></th></tr></thead>
        <tbody>
          ${[...keys]
            .map((k) => {
              const key = approvalKey(baseKey, "field", k);
              const bv = b ? b[k] : undefined;
              const av = a ? a[k] : undefined;
              const changed = JSON.stringify(bv) !== JSON.stringify(av);
              return `<tr class="${changed ? "row-changed" : ""}" data-approve-key="${esc(key)}">
                <td class="mono">${esc(k)}</td>
                <td class="mono cell-before">${esc(compact(bv))}</td>
                <td class="mono cell-after">${esc(compact(av))}</td>
                <td class="col-approve">${approveControls(key)}</td>
              </tr>`;
            })
            .join("")}
        </tbody>
      </table>`;
  }

  function approveControls(key, opts = {}) {
    const applied = getApproval(key);
    const staged = approvalQueue.get(key);
    const shown = staged ? staged.to : applied;
    const label = opts.label || shortKeyLabel(key);
    // One chip; click expands to stage ✓ / ✕ / ↺ — never apply immediately.
    return `
      <div class="approve-ops${opts.inline ? " inline" : ""}${staged ? " is-staged" : ""}" data-approve-root="${esc(key)}" data-approve-label="${esc(label)}">
        <button type="button" class="approve-toggle state-chip state-${shown}${staged ? " staged" : ""}" data-approve-toggle aria-expanded="false" aria-haspopup="true" title="${
          staged
            ? `Queued: ${actionVerb(staged.to)} (applied: ${applied})`
            : `Approval: ${applied} — click for actions`
        }">${chipGlyph(shown)}${staged ? "·" : ""}</button>
        <span class="approve-menu" role="group" aria-label="Stage approval" hidden>
          <button type="button" class="btn-icon approve" data-stage="${esc(key)}" data-to="approved" aria-label="Stage approve" title="Stage approve">✓</button>
          <button type="button" class="btn-icon reject" data-stage="${esc(key)}" data-to="rejected" aria-label="Stage reject" title="Stage reject">✕</button>
          <button type="button" class="btn-icon ghost" data-stage="${esc(key)}" data-to="pending" aria-label="Stage reset" title="Stage reset">↺</button>
        </span>
      </div>`;
  }

  function collectStepKeys(caseId, step) {
    const keys = [];
    (step.mutations || []).forEach((m, i) => {
      const rowKey = approvalKey(caseId, step.id, "mut", i);
      keys.push(rowKey);
      const before = m.before && typeof m.before === "object" ? m.before : {};
      const after = m.after && typeof m.after === "object" ? m.after : {};
      new Set([...Object.keys(before), ...Object.keys(after)]).forEach((f) => {
        keys.push(approvalKey(rowKey, "field", f));
      });
    });
    (step.reads || []).forEach((_, i) => keys.push(approvalKey(caseId, step.id, "read", i)));
    (step.assertions || []).forEach((a) =>
      keys.push(approvalKey(caseId, step.id, "assert", a.id || a.path)),
    );
    keys.push(approvalKey(caseId, step.id, "body"));
    return keys;
  }

  function approvalSummary(keys) {
    let pending = 0,
      approved = 0,
      rejected = 0;
    keys.forEach((k) => {
      const s = getApproval(k);
      if (s === "approved") approved++;
      else if (s === "rejected") rejected++;
      else pending++;
    });
    return { pending, approved, rejected, total: keys.length };
  }

  async function api(path, opts = {}) {
    const headers = new Headers(opts.headers || {});
    if (authState.apiKey && !headers.has("x-alibi-api-key")) {
      headers.set("x-alibi-api-key", authState.apiKey);
    }
    const res = await fetch("/api" + path, { ...opts, headers });
    if (!res.ok) throw new Error(await res.text());
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  function qs() {
    return new URLSearchParams(location.search);
  }

  function parseRoute() {
    const parts = location.pathname.split("/").filter(Boolean);
    const q = qs();
    if (parts[0] === "baseline") return { name: "baseline" };
    if (parts[0] === "hosted") return { name: "hosted" };
    if (parts[0] === "record") {
      return {
        name: "record",
        caseId: q.get("caseId") || undefined,
        suiteId: q.get("suiteId") || undefined,
      };
    }
    if (parts[0] === "runs") {
      return { name: "runs", runId: parts[1], caseId: q.get("caseId") || undefined };
    }
    if (parts[0] === "cases" && parts[1]) return { name: "case", caseId: parts[1] };
    return { name: "cases" };
  }

  function go(path) {
    if (location.pathname + location.search !== path) history.pushState({}, "", path);
    render();
  }

  function setChrome(active, crumbs) {
    navEl.innerHTML = routes
      .map((r) => {
        const isActive =
          ((active === "cases" || active === "case") && r.id === "cases") ||
          (active === "baseline" && r.id === "baseline") ||
          (active === "hosted" && r.id === "hosted") ||
          (active === "record" && r.id === "record") ||
          (active === "runs" && r.id === "runs");
        return `<a href="${r.href}" data-link class="${isActive ? "active" : ""}">${r.label}</a>`;
      })
      .join("");
    if (crumbEl) {
      crumbEl.innerHTML = (crumbs || [])
        .map((c, i) => {
          const sep = i ? `<span class="crumb-sep">/</span>` : "";
          return c.href
            ? `${sep}<a data-link href="${esc(c.href)}">${esc(c.label)}</a>`
            : `${sep}<span class="crumb-current">${esc(c.label)}</span>`;
        })
        .join("");
    }
  }

  async function ensureProjectCtx() {
    if (!ctxEl) return;
    try {
      const [p, cfg] = await Promise.all([
        api(`/projects/${PROJECT_ID}`),
        api("/config").catch(() => null),
      ]);
      if (cfg?.demoTargetUrl) demoTargetUrl = cfg.demoTargetUrl;
      if (cfg?.demoShopUrl) demoShopUrl = cfg.demoShopUrl;
      else if (cfg?.demoTargetUrl && /127\.0\.0\.1|localhost/.test(cfg.demoTargetUrl)) {
        demoShopUrl = cfg.demoTargetUrl;
      }
      const actors = cfg?.demoActors?.length ? cfg.demoActors : DEMO_ACTORS;
      ctxEl.innerHTML = `
        <span class="ctx-label">Project</span>
        <strong>${esc(p.name)}</strong>
        <span class="ctx-id">${esc(p.id)}</span>
        <label class="actor-pick">
          <span class="ctx-label">As</span>
          <select id="actor-select" aria-label="Demo actor">
            ${actors
              .map(
                (a) =>
                  `<option value="${esc(a.name)}" data-key="${esc(a.apiKey)}" ${
                    a.name === authState.actor ? "selected" : ""
                  }>${esc(a.name)}</option>`,
              )
              .join("")}
          </select>
        </label>`;
      const select = document.getElementById("actor-select");
      if (select) {
        select.onchange = () => {
          const opt = select.selectedOptions[0];
          const actor = opt.value;
          const apiKey = opt.getAttribute("data-key") || "";
          saveAuth({ actor, apiKey });
          recordState.recorder = actor;
        };
      }
      ctxEl.dataset.ready = "1";
    } catch {
      /* ignore */
    }
  }

  function stopPoll() {
    if (recordState.poll) {
      clearInterval(recordState.poll);
      recordState.poll = null;
    }
  }

  function headersTable(headers) {
    if (!headers || !Object.keys(headers).length) {
      return `<p class="detail-empty">No headers</p>`;
    }
    return `<table class="data-table">
      <thead><tr><th>Header</th><th>Value</th></tr></thead>
      <tbody>
        ${Object.entries(headers)
          .map(([k, v]) => `<tr><td class="mono">${esc(k)}</td><td class="mono">${esc(v)}</td></tr>`)
          .join("")}
      </tbody>
    </table>`;
  }

  function mutationsTable(mutations, caseId, stepId) {
    if (!mutations?.length) return `<p class="detail-empty">No mutations in this span</p>`;
    return `
      <div class="table-wrap">
        <table class="data-table mut-table">
          <thead>
            <tr>
              <th>Store</th>
              <th>Op</th>
              <th>Table / key</th>
              <th>Before → After</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${mutations
              .map((m, i) => {
                const rowKey = approvalKey(caseId || "session", stepId, "mut", i);
                return `
              <tr class="mut-row" data-approve-key="${esc(rowKey)}">
                <td><span class="tag">${esc(m.plugin)}</span></td>
                <td><span class="step-method">${esc(m.op)}</span></td>
                <td class="mono">${esc(m.target)}</td>
                <td class="diff-cell-stack">
                  ${visualDiff(m.before ?? null, m.after ?? null, "before", "after", {
                    approveBaseKey: rowKey,
                  })}
                </td>
                <td class="col-approve">${approveControls(rowKey)}</td>
              </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>`;
  }

  function readsTable(reads, caseId, stepId) {
    if (!reads?.length) return `<p class="detail-empty">No in-span reads</p>`;
    return `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>Store</th><th>Op</th><th>Table / key</th><th>Result</th><th></th></tr>
          </thead>
          <tbody>
            ${reads
              .map((r, i) => {
                const key = approvalKey(caseId || "session", stepId, "read", i);
                return `<tr data-approve-key="${esc(key)}">
                  <td><span class="tag">${esc(r.plugin)}</span></td>
                  <td><span class="step-method">${esc(r.op)}</span></td>
                  <td class="mono">${esc(r.target)}</td>
                  <td><pre class="code-block tight">${esc(pretty(r.result))}</pre></td>
                  <td class="col-approve">${approveControls(key)}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>`;
  }

  function assertionsTable(assertions, ignores, caseId, stepId) {
    const rows = (assertions || [])
      .map((a) => {
        const key = approvalKey(caseId, stepId, "assert", a.id || a.path);
        return `<tr data-approve-key="${esc(key)}">
          <td class="mono">${esc(a.path)}</td>
          <td>${esc(a.kind)}</td>
          <td class="mono">${a.expected !== undefined ? esc(compact(a.expected)) : "—"}</td>
          <td class="col-approve">${approveControls(key)}</td>
        </tr>`;
      })
      .join("");
    const ign = (ignores || [])
      .map((x) => `<tr><td class="mono">${esc(x.path)}</td><td colspan="3">${esc(x.reason || "ignored")}</td></tr>`)
      .join("");
    return `
      <div class="assert-grid">
        <div>
          <h5>Assertions</h5>
          ${
            rows
              ? `<table class="data-table"><thead><tr><th>Path</th><th>Kind</th><th>Expected</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
              : `<p class="detail-empty">None</p>`
          }
        </div>
        <div>
          <h5>Ignore rules</h5>
          ${
            ign
              ? `<table class="data-table"><thead><tr><th>Path</th><th>Reason</th></tr></thead><tbody>${ign}</tbody></table>`
              : `<p class="detail-empty">None</p>`
          }
        </div>
      </div>`;
  }

  function renderStepCards(steps, opts = {}) {
    if (!steps.length) return null;
    const caseId = opts.caseId || "session";
    return steps
      .map((s, idx) => {
        const open = opts.openFirst && idx === 0 ? "open" : "";
        const status = s.response?.status;
        const keys = collectStepKeys(caseId, s);
        const sum = approvalSummary(keys);
        const bodyKey = approvalKey(caseId, s.id, "body");
        return `
      <details class="step step-inspect" data-step-id="${esc(s.id)}" ${open}>
        <summary>
          <span class="step-summary">
            <span class="api-call">
              <span class="step-method">${esc(s.request.method)}</span>
              <span class="step-path">${esc(s.request.path)}</span>
              ${status != null ? `<span class="status-badge">${esc(status)}</span>` : ""}
              ${s.source === "browser" || s.browser ? `<span class="tag">browser</span>` : ""}
            </span>
            <span class="step-meta">
              #${s.order}
              ${s.browser ? `· ${esc(s.browser.type)} ` : ""}
              · ${(s.mutations || []).length} mut
              · ${(s.reads || []).length} read
              · <span class="state-chip state-pending">${sum.pending} pending</span>
              <span class="state-chip state-approved">${sum.approved} ok</span>
              ${sum.rejected ? `<span class="state-chip state-rejected">${sum.rejected} rejected</span>` : ""}
            </span>
          </span>
          <span class="step-chev" aria-hidden="true"></span>
        </summary>
        <div class="step-detail">
          <div class="step-toolbar">
            <button type="button" class="btn btn-ghost btn-sm" data-approve-all-step="${esc(caseId)}|${esc(s.id)}">Queue approve step</button>
            <span class="stub-note" style="margin:0">Stubbed — local approval state only</span>
          </div>

          <section class="inspect-block">
            <div class="inspect-head">
              <h4>1 · ${s.source === "browser" || s.browser ? "Browser action" : "API call"}</h4>
            </div>
            <div class="api-summary">
              <dl class="kv dense">
                <dt>Method</dt><dd>${esc(s.request.method)}</dd>
                <dt>Path</dt><dd class="mono">${esc(s.request.path)}</dd>
                <dt>Status</dt><dd>${status != null ? esc(status) : "—"}</dd>
                ${
                  s.browser
                    ? `<dt>Browser</dt><dd class="mono">${esc(s.browser.type)}${s.browser.selector ? " · " + esc(s.browser.selector) : ""}${s.browser.url ? " · " + esc(s.browser.url) : ""}</dd>`
                    : ""
                }
              </dl>
              <h5>Headers</h5>
              ${headersTable(s.request.headers)}
            </div>
            <div class="body-diff-block" data-approve-key="${esc(bodyKey)}">
              <div class="inspect-head sub">
                <h5>Request body ↔ Response body</h5>
                ${approveControls(bodyKey, { inline: true })}
              </div>
              ${visualDiff(s.request?.body ?? null, s.response?.body ?? null, "request body", "response body")}
            </div>
          </section>

          <section class="inspect-block">
            <div class="inspect-head"><h4>2 · SQL / Redis mutations</h4></div>
            ${mutationsTable(s.mutations, caseId, s.id)}
          </section>

          <section class="inspect-block">
            <div class="inspect-head"><h4>3 · In-span reads</h4></div>
            ${readsTable(s.reads, caseId, s.id)}
          </section>

          ${
            opts.showAsserts
              ? `<section class="inspect-block">
                  <div class="inspect-head"><h4>4 · Assertions</h4></div>
                  ${assertionsTable(s.assertions, s.ignoreRules, caseId, s.id)}
                </section>`
              : ""
          }
        </div>
      </details>`;
      })
      .join("");
  }

  function timelineHtml(status, steps, emptyKind, opts = {}) {
    const cards = renderStepCards(steps, {
      showAsserts: emptyKind === "case" || opts.showAsserts,
      openFirst: opts.openFirst,
      caseId: opts.caseId,
    });
    if (cards) return cards;
    if (emptyKind === "case") {
      return `<div class="empty-card">
        <strong>No steps in this case yet.</strong>
        <p>Author the path with Record, then save as this case.</p>
        <a class="btn btn-primary" data-link href="${esc(opts.recordHref || "/record")}">Record steps</a>
      </div>`;
    }
    if (status === "recording") {
      return `<div class="empty-card quiet"><strong>Listening.</strong><p>Inbound APIs appear as inspectable steps with tables and diffs.</p></div>`;
    }
    if (status === "stopped") {
      return `<div class="empty-card"><strong>Recording stopped.</strong><p>Use <strong>Save as case</strong> in the sidebar, or start again.</p></div>`;
    }
    return `<div class="empty-card quiet"><strong>Author a case.</strong><p>Start recording to capture side-effect contracts.</p></div>`;
  }

  function readDiffPayload(box) {
    const id = box.getAttribute("data-diff-id");
    if (!id) return null;
    return diffPayloads.get(id) || null;
  }

  function paintFieldPick(box, path) {
    const panel = box.querySelector("[data-field-pick]");
    const payload = readDiffPayload(box);
    if (!panel || !payload) return;
    box.querySelectorAll(".json-tok.is-selected").forEach((t) => t.classList.remove("is-selected"));
    if (!path) {
      panel.innerHTML = `<p class="field-pick-hint">Click a key or value in the JSON to inspect that field.</p>`;
      return;
    }
    box.querySelectorAll(".json-tok[data-json-path]").forEach((t) => {
      if (t.getAttribute("data-json-path") === path) t.classList.add("is-selected");
    });
    const entries = collectJsonDiff(payload.left, payload.right);
    const entryByPath = new Map(entries.map((e) => [e.path, e]));
    const entry = entryForPath(payload.left, payload.right, path, entryByPath);
    panel.innerHTML = fieldPickHtml(
      entry,
      payload.leftLabel || "before",
      payload.rightLabel || "after",
      payload.approveBaseKey,
    );
    // Re-bind approve expand on the freshly injected field-pick controls
    panel.querySelectorAll("[data-approve-toggle]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const ops = btn.closest(".approve-ops");
        if (!ops) return;
        const open = !ops.classList.contains("is-open");
        closeAllApproveMenus(open ? ops : null);
        ops.classList.toggle("is-open", open);
        btn.setAttribute("aria-expanded", open ? "true" : "false");
        const menu = ops.querySelector(".approve-menu");
        if (menu) menu.hidden = !open;
      });
    });
    panel.querySelectorAll("[data-stage]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const key = btn.getAttribute("data-stage");
        const to = btn.getAttribute("data-to");
        const ops = btn.closest(".approve-ops");
        const label = ops?.getAttribute("data-approve-label") || shortKeyLabel(key);
        stageApproval(key, to, label);
        closeAllApproveMenus();
      });
    });
    panel.querySelectorAll("[data-clear-field-pick]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        paintFieldPick(box, null);
      });
    });
  }

  function bindDiffTabs(root) {
    root.querySelectorAll(".json-diff").forEach((box) => {
      box.querySelectorAll("[data-diff-tab]").forEach((tab) => {
        tab.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const name = tab.getAttribute("data-diff-tab");
          box.querySelectorAll("[data-diff-tab]").forEach((t) => t.classList.toggle("active", t === tab));
          box.querySelectorAll("[data-diff-pane]").forEach((p) => {
            p.classList.toggle("active", p.getAttribute("data-diff-pane") === name);
          });
        });
      });

      if (box.getAttribute("data-has-field-pick") !== "1") return;
      box.querySelectorAll("[data-json-path]").forEach((tok) => {
        tok.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const path = tok.getAttribute("data-json-path");
          paintFieldPick(box, path);
        });
      });
    });
  }

  function closeAllApproveMenus(except) {
    document.querySelectorAll(".approve-ops.is-open").forEach((root) => {
      if (except && root === except) return;
      root.classList.remove("is-open");
      const toggle = root.querySelector("[data-approve-toggle]");
      const menu = root.querySelector(".approve-menu");
      if (toggle) toggle.setAttribute("aria-expanded", "false");
      if (menu) menu.hidden = true;
    });
  }

  function bindApprovalClicks(root, caseId, steps) {
    bindDiffTabs(root);
    paintApprovalQueue();

    root.querySelectorAll("[data-approve-toggle]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const ops = btn.closest(".approve-ops");
        if (!ops) return;
        const open = !ops.classList.contains("is-open");
        closeAllApproveMenus(open ? ops : null);
        ops.classList.toggle("is-open", open);
        btn.setAttribute("aria-expanded", open ? "true" : "false");
        const menu = ops.querySelector(".approve-menu");
        if (menu) menu.hidden = !open;
      });
    });

    root.querySelectorAll("[data-stage]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const key = btn.getAttribute("data-stage");
        const to = btn.getAttribute("data-to");
        const ops = btn.closest(".approve-ops");
        const label = ops?.getAttribute("data-approve-label") || shortKeyLabel(key);
        stageApproval(key, to, label);
        closeAllApproveMenus();
      });
    });

    root.querySelectorAll("[data-approve-all-step]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        const [cid, sid] = (btn.getAttribute("data-approve-all-step") || "").split("|");
        const step = (steps || []).find((s) => s.id === sid);
        if (!step) return;
        const entries = collectStepKeys(cid, step).map((key) => ({
          key,
          label: shortKeyLabel(key),
        }));
        stageMany(entries, "approved");
      });
    });

    const allBtn = root.querySelector("[data-approve-all-case]");
    if (allBtn) {
      allBtn.addEventListener("click", (e) => {
        e.preventDefault();
        const entries = [];
        (steps || []).forEach((s) =>
          collectStepKeys(caseId, s).forEach((key) => entries.push({ key, label: shortKeyLabel(key) })),
        );
        stageMany(entries, "approved");
      });
    }
  }

  // Close expand menus when clicking elsewhere
  document.addEventListener("click", (e) => {
    if (e.target.closest(".approve-ops")) return;
    closeAllApproveMenus();
  });

  async function renderCasesHome() {
    const [projects, suites, cases, baselines] = await Promise.all([
      api("/projects"),
      api(`/projects/${PROJECT_ID}/suites`),
      api(`/projects/${PROJECT_ID}/cases`),
      api(`/projects/${PROJECT_ID}/baselines`),
    ]);
    const p = projects[0];
    const active = baselines.find((b) => b.id === p.activeBaselineId);
    const bySuite = new Map();
    for (const s of suites) bySuite.set(s.id, []);
    for (const c of cases) {
      if (!bySuite.has(c.suiteId)) bySuite.set(c.suiteId, []);
      bySuite.get(c.suiteId).push(c);
    }
    setChrome("cases", [
      { label: "Workspace", href: "/" },
      { label: p?.name || PROJECT_ID },
      { label: "Cases" },
    ]);
    appEl.innerHTML = `
      <section class="view hero">
        <p class="brand-hero">Alibi<em>.AI</em></p>
        <h2>Your test cases</h2>
        <p>Living contracts of API side effects — inspect steps as tables and diffs, approve drift field by field.</p>
      </section>
      <div class="home-toolbar">
        <div class="project-context">
          <span class="label">Project</span>
          <strong>${esc(p?.name ?? PROJECT_ID)}</strong>
          <span class="meta">${esc(p?.id)}</span>
          ${active ? `<a class="pill-link" data-link href="/baseline">Baseline v${active.version}</a>` : ""}
        </div>
        <div class="btn-row" style="margin:0">
          <a class="btn btn-primary" data-link href="/record">Record new case</a>
        </div>
      </div>
      ${[...bySuite.entries()]
        .map(([suiteId, suiteCases]) => {
          const suite = suites.find((s) => s.id === suiteId);
          return `
        <div class="section-head">
          <h3>Suite · ${esc(suite?.name || "suite")}</h3>
          <div class="section-actions">
            <span class="meta">${suiteCases.length} case${suiteCases.length === 1 ? "" : "s"}</span>
            <a data-link href="/record?suiteId=${esc(suiteId)}">Record in suite</a>
          </div>
        </div>
        <div class="case-list">
          ${
            suiteCases.length
              ? suiteCases
                  .map(
                    (c) => `
            <a class="case-row" data-link href="/cases/${esc(c.id)}">
              <div>
                <strong>${esc(c.name)}</strong>
                <div class="meta">v${c.caseVersion} · baseline v${c.baselineVersion}${c.owner ? ` · ${esc(c.owner)}` : ""}</div>
                <div class="case-tags">${(c.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
              </div>
              <div class="case-row-aside">
                <span class="step-count">${(c.steps || []).length} steps</span>
                <span class="chev" aria-hidden="true">→</span>
              </div>
            </a>`,
                  )
                  .join("")
              : `<div class="empty-card"><strong>No cases.</strong><p>Record a path to create one.</p>
                  <a class="btn btn-primary" data-link href="/record?suiteId=${esc(suiteId)}">Record new case</a></div>`
          }
        </div>`;
        })
        .join("")}
    `;
  }

  async function renderCase(caseId) {
    const [c, suites, runs, project] = await Promise.all([
      api("/cases/" + caseId),
      api(`/projects/${PROJECT_ID}/suites`),
      api(`/runs?projectId=${PROJECT_ID}`),
      api(`/projects/${PROJECT_ID}`),
    ]);
    const suite = suites.find((s) => s.id === c.suiteId);
    const caseRuns = runs.filter((r) => r.caseId === caseId);
    const recordHref = `/record?caseId=${encodeURIComponent(c.id)}&suiteId=${encodeURIComponent(c.suiteId)}`;
    const allKeys = [];
    (c.steps || []).forEach((s) => allKeys.push(...collectStepKeys(c.id, s)));
    const sum = approvalSummary(allKeys);

    setChrome("case", [
      { label: project.name, href: "/" },
      { label: suite?.name || "suite", href: "/" },
      { label: c.name },
    ]);

    appEl.innerHTML = `
      <section class="view case-layout">
        <aside class="case-side">
          <div class="label">Case</div>
          <h1 class="case-title">${esc(c.name)}</h1>
          <p class="case-sub">${esc(suite?.name || "suite")} · ${esc(c.projectId)}</p>
          <dl class="kv compact">
            <dt>Case</dt><dd>v${c.caseVersion}</dd>
            <dt>Baseline</dt><dd><a data-link href="/baseline">v${c.baselineVersion}</a></dd>
            <dt>Owner</dt><dd>${esc(c.owner || "—")}</dd>
            <dt>Fingerprint</dt><dd>${esc(c.schemaFingerprint || "—")}</dd>
          </dl>
          <div class="case-tags" style="margin:0.85rem 0">
            ${(c.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
          </div>
          <div class="approval-summary">
            <span class="state-chip state-pending">${sum.pending} pending</span>
            <span class="state-chip state-approved">${sum.approved} approved</span>
            <span class="state-chip state-rejected">${sum.rejected} rejected</span>
          </div>
          <div class="btn-row stacked">
            <button type="button" class="btn btn-primary" data-approve-all-case>Queue approve all</button>
            <button type="button" class="btn btn-ghost" id="run-verify-live" data-case-id="${esc(c.id)}">Run verify-live</button>
            <a class="btn btn-ghost" data-link href="/runs?caseId=${esc(c.id)}">View runs</a>
            <a class="btn btn-ghost" data-link href="${esc(recordHref)}">Re-record · author</a>
          </div>
          <p class="stub-note" id="verify-live-status">Verify-live replays against ${esc(demoTargetUrl)} as ${esc(authState.actor)}.</p>
          <p class="stub-note">Approve chips stage into the queue — Confirm applies (sessionStorage).</p>
          ${
            caseRuns.length
              ? `<div class="side-runs"><div class="label">Recent runs</div>
                  ${caseRuns
                    .slice(0, 3)
                    .map(
                      (r) =>
                        `<a class="mini-run" data-link href="/runs/${esc(r.id)}"><span class="tag ${r.status === "failed" ? "fail" : ""}">${esc(r.status)}</span> baseline v${esc(r.baselineVersion)}</a>`,
                    )
                    .join("")}
                </div>`
              : `<div class="empty-card quiet small"><strong>No runs yet.</strong><p>Verify-live to surface drift.</p></div>`
          }
        </aside>
        <div class="case-hero">
          <div class="record-hero-head">
            <div>
              <h2 class="timeline-heading">Step inspection</h2>
              <p>API summary → SQL/Redis tables → body &amp; state diffs. Approve the whole step or individual rows/fields.</p>
            </div>
            <a data-link href="/">All cases</a>
          </div>
          <div class="timeline" id="case-timeline">
            ${timelineHtml("idle", c.steps || [], "case", { recordHref, openFirst: true, caseId: c.id })}
          </div>
        </div>
      </section>`;
    bindApprovalClicks(appEl, c.id, c.steps || []);
    const verifyBtn = document.getElementById("run-verify-live");
    if (verifyBtn) {
      verifyBtn.onclick = async () => {
        const statusEl = document.getElementById("verify-live-status");
        verifyBtn.disabled = true;
        if (statusEl) statusEl.textContent = "Running verify-live…";
        try {
          const result = await api(`/projects/${PROJECT_ID}/verify-live`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              caseId: c.id,
              targetBaseUrl: demoTargetUrl,
            }),
          });
          const runId = result?.run?.id;
          if (runId) go(`/runs/${runId}`);
          else go(`/runs?caseId=${encodeURIComponent(c.id)}`);
        } catch (err) {
          if (statusEl) statusEl.textContent = `Verify-live failed: ${err.message || err}`;
          verifyBtn.disabled = false;
        }
      };
    }
  }

  async function renderBaseline() {
    const [project, baselines, cases] = await Promise.all([
      api(`/projects/${PROJECT_ID}`),
      api(`/projects/${PROJECT_ID}/baselines`),
      api(`/projects/${PROJECT_ID}/cases`),
    ]);
    const active = baselines.find((b) => b.id === project.activeBaselineId) || baselines[0];
    const pinned = cases.filter((c) => c.baselineVersion === active?.version);
    setChrome("baseline", [{ label: project.name, href: "/" }, { label: "Baseline" }]);
    appEl.innerHTML = `
      <section class="view">
        <div class="journey-banner">
          <div>
            <strong>Project context for cases</strong>
            <p>Cases pin a baseline version. Restore before verify-live.</p>
          </div>
          <a class="btn btn-ghost" data-link href="/">Browse cases</a>
        </div>
        <div class="panel">
          <h3>Active snapshot · v${esc(active?.version)}</h3>
          <p class="lede">${esc(active?.label || "Unlabeled")} · ${pinned.length} case${pinned.length === 1 ? "" : "s"} pin this version</p>
          <dl class="kv">
            <dt>Fingerprint</dt><dd>${esc(active?.schemaFingerprint || "—")}</dd>
            <dt>SQL ref</dt><dd>${esc(active?.storageRefs?.sql || "—")}</dd>
            <dt>Redis ref</dt><dd>${esc(active?.storageRefs?.redis || "—")}</dd>
          </dl>
          <div class="btn-row">
            <button class="btn btn-primary" type="button" disabled>Capture</button>
            <button class="btn btn-ghost" type="button" disabled>Restore sandbox</button>
          </div>
        </div>
        ${
          pinned.length
            ? `<div class="panel"><h3>Cases on this baseline</h3>
                <div class="case-list tight">
                  ${pinned.map((c) => `<a class="case-row compact" data-link href="/cases/${esc(c.id)}"><strong>${esc(c.name)}</strong><span class="step-count">${(c.steps || []).length} steps</span></a>`).join("")}
                </div></div>`
            : ""
        }
        <div class="panel">
          <h3>Versions</h3>
          <ul class="baseline-versions">
            ${baselines
              .map(
                (b) => `<li><span>v${b.version} · ${esc(b.label || "unnamed")}</span>
                ${b.id === project.activeBaselineId ? '<span class="tag">Active</span>' : '<span class="tag muted">Stored</span>'}</li>`,
              )
              .join("")}
          </ul>
        </div>
      </section>`;
  }

  function bindRecordControls() {
    const startBtn = document.getElementById("start");
    const stopBtn = document.getElementById("stop");
    const saveBtn = document.getElementById("save-case");
    const statusEl = document.getElementById("rec-status");
    const timeline = document.getElementById("timeline");
    recordState.recorder = authState.actor || "Junnu";
    const paint = (status, steps) => {
      statusEl.className = "status-chip" + (status === "recording" ? " recording" : "");
      statusEl.innerHTML = `<span class="dot"></span><span>${
        recordState.sessionId
          ? `Session ${esc(recordState.sessionId.slice(0, 8))} · ${esc(status)}`
          : "Idle · ready to author"
      }</span>`;
      timeline.innerHTML = timelineHtml(status, steps || [], "record", {
        openFirst: true,
        caseId: recordState.caseId || "session",
      });
      bindDiffTabs(timeline);
      startBtn.disabled = status === "recording";
      stopBtn.disabled = status !== "recording";
      const openShop = document.getElementById("open-shop");
      if (openShop) {
        openShop.disabled = !recordState.sessionId || !recordState.sandboxId;
      }
      if (saveBtn) {
        saveBtn.disabled = !recordState.sessionId || status === "recording";
      }
    };
    const refresh = async () => {
      if (!recordState.sessionId) return;
      const data = await api("/sessions/" + recordState.sessionId);
      recordState.lastSteps = data.steps || [];
      paint(data.status, recordState.lastSteps);
    };
    const openShopBtn = document.getElementById("open-shop");
    const openCoffeeShop = () => {
      if (!recordState.sessionId || !recordState.sandboxId) return;
      const url = new URL(demoShopUrl.replace(/\/$/, "") + "/");
      url.searchParams.set("sessionId", recordState.sessionId);
      url.searchParams.set("sandboxId", recordState.sandboxId);
      window.open(url.toString(), "_blank", "noopener,noreferrer");
    };
    if (openShopBtn) {
      openShopBtn.onclick = () => openCoffeeShop();
    }
    startBtn.onclick = async () => {
      document.getElementById("sandbox-meta")?.remove();
      const payload = {
        suiteId: recordState.suiteId || undefined,
        isolationMode: "warm_pool",
        recorder: authState.actor || "Junnu",
      };
      recordState.recorder = payload.recorder;
      const data = await api(`/projects/${PROJECT_ID}/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      recordState.sessionId = data.id;
      recordState.sandboxId = data.sandboxId || data.sandbox?.id || null;
      recordState.sandbox = data.sandbox || null;
      window.__alibiSessionId = data.id;
      window.__alibiSandboxId = recordState.sandboxId;
      recordState.lastSteps = [];
      paint("recording", []);
      const chip = document.getElementById("rec-status");
      if (chip && recordState.sandbox) {
        const sb = recordState.sandbox;
        chip.insertAdjacentHTML(
          "afterend",
          `<p class="stub-note" id="sandbox-meta">sandbox <code>${esc(sb.id.slice(0, 8))}</code> · ${esc(sb.mode)} · ${esc(sb.label || sb.dataPlane)}</p>`,
        );
      }
      if (openShopBtn) openShopBtn.disabled = !recordState.sandboxId;
      stopPoll();
      recordState.poll = window.setInterval(refresh, 1000);
      openCoffeeShop();
    };
    stopBtn.onclick = async () => {
      if (!recordState.sessionId) return;
      await api("/sessions/" + recordState.sessionId + "/stop", { method: "POST" });
      stopPoll();
      await refresh();
    };
    if (saveBtn) {
      saveBtn.onclick = async () => {
        if (!recordState.sessionId) return;
        const defaultName =
          recordState.mode === "rerecord" ? "re-record" : `${authState.actor} checkout`;
        const name = window.prompt("Case name", defaultName);
        if (!name || !name.trim()) return;
        saveBtn.disabled = true;
        try {
          const c = await api(`/sessions/${recordState.sessionId}/save-case`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: name.trim(),
              suiteId: recordState.suiteId || undefined,
              tags: ["ui"],
            }),
          });
          stopPoll();
          recordState.sessionId = null;
          go(`/cases/${c.id}`);
        } catch (err) {
          saveBtn.disabled = false;
          window.alert(`Save failed: ${err.message || err}`);
        }
      };
    }
    if (recordState.sessionId) {
      api("/sessions/" + recordState.sessionId).then((data) => {
        paint(data.status, data.steps || []);
        if (data.status === "recording" && !recordState.poll) {
          recordState.poll = window.setInterval(refresh, 1000);
        }
      });
    } else paint("idle", []);
  }

  async function renderRecord(route) {
    const [project, suites, cases] = await Promise.all([
      api(`/projects/${PROJECT_ID}`),
      api(`/projects/${PROJECT_ID}/suites`),
      api(`/projects/${PROJECT_ID}/cases`),
    ]);
    if (route.suiteId) recordState.suiteId = route.suiteId;
    if (route.caseId) {
      recordState.caseId = route.caseId;
      recordState.mode = "rerecord";
      const c = cases.find((x) => x.id === route.caseId);
      if (c) recordState.suiteId = c.suiteId;
    } else {
      recordState.caseId = null;
      recordState.mode = "new";
    }
    if (!recordState.suiteId && suites[0]) recordState.suiteId = suites[0].id;
    const targetCase = recordState.caseId ? cases.find((c) => c.id === recordState.caseId) : null;
    setChrome("record", [
      { label: project.name, href: "/" },
      ...(targetCase
        ? [
            { label: suites.find((s) => s.id === targetCase.suiteId)?.name || "suite", href: "/" },
            { label: targetCase.name, href: `/cases/${targetCase.id}` },
            { label: "Re-record" },
          ]
        : [{ label: "Record new case" }]),
    ]);
    appEl.innerHTML = `
      <section class="view record-layout">
        <aside class="record-side">
          <div class="label">${recordState.mode === "rerecord" ? "Re-record case" : "Author a case"}</div>
          <p class="project-name">${esc(project.name)}</p>
          ${
            targetCase
              ? `<div class="target-case"><span class="label">Case</span>
                  <a data-link href="/cases/${esc(targetCase.id)}">${esc(targetCase.name)}</a></div>`
              : `<p class="stub-note" style="margin-top:0">New case in the selected suite.</p>`
          }
          <label class="field">
            <span class="label">Suite</span>
            <select id="suite-select" ${targetCase ? "disabled" : ""}>
              ${suites.map((s) => `<option value="${esc(s.id)}" ${s.id === recordState.suiteId ? "selected" : ""}>${esc(s.name)}</option>`).join("")}
            </select>
          </label>
          <p class="stub-note" style="margin-top:0.4rem">Recording as <strong>${esc(authState.actor)}</strong> (change in the top bar).</p>
          <div id="rec-status" class="status-chip"><span class="dot"></span><span>Idle</span></div>
          <div class="btn-row" style="margin-top:0">
            <button class="btn btn-primary" id="start" type="button">Start</button>
            <button class="btn btn-ghost" id="stop" type="button" disabled>Stop</button>
          </div>
          <button class="btn btn-primary" id="open-shop" type="button" disabled style="margin-top:0.55rem;width:100%">Open Corner Cup</button>
          <p class="stub-note" style="margin-top:0.45rem">Start opens the coffee shop with your sandbox. Order there; steps land on this timeline.</p>
          <button class="btn btn-ghost" id="save-case" type="button" disabled style="margin-top:0.55rem;width:100%">Save as case</button>
          <div class="browser-drive panel-inset" id="browser-drive">
            <div class="label">Browser drive</div>
            <p class="stub-note" style="margin-top:0">Optional: log UI actions into this session (alongside API steps from Corner Cup).</p>
            <label class="field">
              <span class="label">App URL</span>
              <input id="browser-url" type="url" placeholder="http://127.0.0.1:4200/" value="http://127.0.0.1:4200/" />
            </label>
            <label class="field">
              <span class="label">Selector / value</span>
              <input id="browser-selector" type="text" placeholder="#pay or CSS selector" />
            </label>
            <label class="field">
              <span class="label">Fill value</span>
              <input id="browser-value" type="text" placeholder="optional" />
            </label>
            <div class="btn-row wrap">
              <button class="btn btn-ghost btn-sm" type="button" data-browser-action="navigate">Navigate</button>
              <button class="btn btn-ghost btn-sm" type="button" data-browser-action="click">Click</button>
              <button class="btn btn-ghost btn-sm" type="button" data-browser-action="fill">Fill</button>
              <button class="btn btn-ghost btn-sm" type="button" data-browser-action="submit">Submit</button>
            </div>
            <p class="stub-note" id="browser-recorder-hint">Start a session to enable capture. Or load <code>/recorder.js</code> on the app.</p>
          </div>
          <p class="stub-note">${targetCase ? `<a data-link href="/cases/${esc(targetCase.id)}">Back to case</a>` : `<a data-link href="/">Browse cases</a>`}</p>
        </aside>
        <div class="record-hero">
          <div class="record-hero-head">
            <div>
              <h1>Recording timeline</h1>
              <p>API + browser steps share table + diff inspection.</p>
            </div>
          </div>
          <div id="timeline" class="timeline"></div>
        </div>
      </section>`;
    const select = document.getElementById("suite-select");
    if (select && !select.disabled) {
      select.onchange = (e) => {
        recordState.suiteId = e.target.value;
      };
    }
    bindRecordControls();
    bindBrowserDrive();
  }

  function bindBrowserDrive() {
    const root = document.getElementById("browser-drive");
    if (!root) return;
    root.onclick = async (e) => {
      const btn = e.target.closest("[data-browser-action]");
      if (!btn) return;
      if (!recordState.sessionId) {
        const hint = document.getElementById("browser-recorder-hint");
        if (hint) hint.textContent = "Start a record session first.";
        return;
      }
      const type = btn.getAttribute("data-browser-action");
      const url = document.getElementById("browser-url")?.value?.trim();
      const selector = document.getElementById("browser-selector")?.value?.trim();
      const value = document.getElementById("browser-value")?.value;
      await api(`/sessions/${recordState.sessionId}/browser-steps`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type,
          url: url || undefined,
          selector: selector || undefined,
          value: value || undefined,
          timestamp: new Date().toISOString(),
        }),
      });
      const data = await api("/sessions/" + recordState.sessionId);
      recordState.lastSteps = data.steps || [];
      const timeline = document.getElementById("timeline");
      const statusEl = document.getElementById("rec-status");
      if (timeline) {
        timeline.innerHTML = timelineHtml(data.status, recordState.lastSteps, "record", {
          openFirst: true,
          caseId: recordState.caseId || "session",
        });
        bindDiffTabs(timeline);
      }
      if (statusEl && data.status === "recording") {
        /* keep chip */
      }
      const hint = document.getElementById("browser-recorder-hint");
      if (hint) {
        hint.innerHTML = `Captured <code>${esc(type)}</code>. Session script: <code>&lt;script src="/recorder.js" data-alibi-session="${esc(recordState.sessionId)}"&gt;</code>`;
      }
    };
  }

  async function renderHosted() {
    const [project, envs, template] = await Promise.all([
      api(`/projects/${PROJECT_ID}`),
      api(`/projects/${PROJECT_ID}/hosted-envs`),
      api("/hosted/template"),
    ]);
    setChrome("hosted", [
      { label: project.name, href: "/" },
      { label: "Hosted envs" },
    ]);
    const rows = (envs || [])
      .map(
        (e) => `<tr>
          <td><strong>${esc(e.name)}</strong><div class="meta mono">${esc(e.id.slice(0, 8))}</div></td>
          <td><span class="tag">${esc(e.provider)}</span></td>
          <td><span class="status-badge">${esc(e.status)}</span></td>
          <td class="mono">${esc(e.endpoints?.app || "—")}</td>
          <td>
            <div class="btn-row wrap">
              <button type="button" class="btn btn-ghost btn-sm" data-hosted-provision="${esc(e.id)}">Provision</button>
              <button type="button" class="btn btn-ghost btn-sm" data-hosted-stop="${esc(e.id)}">Stop</button>
            </div>
          </td>
        </tr>`,
      )
      .join("");
    appEl.innerHTML = `
      <section class="view">
        <div class="journey-banner">
          <div>
            <strong>Hosted environments</strong>
            <p>Optional managed/compose staging. BYO staging still works — this registers named endpoints for the project.</p>
          </div>
          <div class="btn-row" style="margin:0">
            <button class="btn btn-primary" type="button" id="hosted-create">Create env</button>
          </div>
        </div>
        <div class="panel">
          <h3>Environments</h3>
          ${
            rows
              ? `<table class="data-table"><thead><tr><th>Name</th><th>Provider</th><th>Status</th><th>App</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
              : `<p class="detail-empty">No hosted envs yet.</p>`
          }
        </div>
        <div class="panel">
          <h3>Template</h3>
          <pre class="code-block">${esc(JSON.stringify(template, null, 2))}</pre>
          <p class="stub-note">Config: <code>docker/hosted.example.json</code> · <code>ALIBI_HOSTED_TEMPLATE</code></p>
        </div>
      </section>`;
    document.getElementById("hosted-create").onclick = async () => {
      const name = prompt("Hosted env name", `sandbox-${Date.now().toString(36).slice(-4)}`);
      if (!name) return;
      await api(`/projects/${PROJECT_ID}/hosted-envs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, provider: "compose" }),
      });
      await renderHosted();
    };
    appEl.onclick = async (e) => {
      const provision = e.target.closest("[data-hosted-provision]");
      const stop = e.target.closest("[data-hosted-stop]");
      if (provision) {
        await api(`/hosted-envs/${provision.getAttribute("data-hosted-provision")}/provision`, {
          method: "POST",
        });
        await renderHosted();
      } else if (stop) {
        await api(`/hosted-envs/${stop.getAttribute("data-hosted-stop")}/stop`, {
          method: "POST",
        });
        await renderHosted();
      }
    };
  }

  async function renderRuns(route) {
    const [runs, cases, project] = await Promise.all([
      api(`/runs?projectId=${PROJECT_ID}`),
      api(`/projects/${PROJECT_ID}/cases`),
      api(`/projects/${PROJECT_ID}`),
    ]);
    const caseName = (id) => cases.find((c) => c.id === id)?.name || id;
    const filterCaseId = route.caseId;
    const filtered = filterCaseId ? runs.filter((r) => r.caseId === filterCaseId) : runs;
    const filterCase = filterCaseId ? cases.find((c) => c.id === filterCaseId) : null;

    if (route.runId) {
      const run = await api("/runs/" + route.runId);
      const c = cases.find((x) => x.id === run.caseId);
      setChrome("runs", [
        { label: project.name, href: "/" },
        ...(c ? [{ label: c.name, href: `/cases/${c.id}` }] : []),
        { label: "Run" },
      ]);
      appEl.innerHTML = `
        <section class="view">
          <div class="journey-banner">
            <div>
              <strong>${esc(run.status)} · verify-live</strong>
              <p>Result for <a data-link href="/cases/${esc(run.caseId)}">${esc(caseName(run.caseId))}</a> · baseline v${esc(run.baselineVersion)}</p>
            </div>
            <div class="btn-row" style="margin:0">
              <a class="btn btn-ghost" data-link href="/cases/${esc(run.caseId)}">Open case</a>
              <a class="btn btn-ghost" data-link href="/record?caseId=${esc(run.caseId)}">Re-record</a>
            </div>
          </div>
          <div class="panel">
            ${(run.stepResults || [])
              .map((sr, i) => {
                const step = c?.steps?.find((s) => s.id === sr.stepId);
                return `
              <details class="step step-inspect" ${!sr.passed ? "open" : ""}>
                <summary>
                  <span class="step-summary">
                    <span class="api-call">
                      <span class="tag ${sr.passed ? "" : "fail"}">${sr.passed ? "pass" : "fail"}</span>
                      ${
                        step
                          ? `<span class="step-method">${esc(step.request.method)}</span><span class="step-path">${esc(step.request.path)}</span>`
                          : `<span class="mono">step ${i + 1}</span>`
                      }
                    </span>
                    <span class="step-meta">${(sr.diffs || []).length} diffs</span>
                  </span>
                </summary>
                <div class="step-detail">
                  ${(sr.diffs || [])
                    .map(
                      (d) => `
                    <div class="inspect-block">
                      <div class="inspect-head"><h4>${esc(d.plugin)} · ${esc(d.target)}</h4></div>
                      <p class="lede" style="margin-bottom:0.5rem">${esc(d.message)}</p>
                      ${visualDiff(d.expected, d.actual, "expected", "actual")}
                    </div>`,
                    )
                    .join("") || `<p class="detail-empty">No diffs</p>`}
                  ${
                    step
                      ? `<section class="inspect-block"><div class="inspect-head"><h4>Case mutations (reference)</h4></div>
                          ${mutationsTable(step.mutations, c.id, step.id)}</section>`
                      : ""
                  }
                </div>
              </details>`;
              })
              .join("")}
          </div>
        </section>`;
      bindDiffTabs(appEl);
      if (c) bindApprovalClicks(appEl, c.id, c.steps || []);
      return;
    }

    setChrome("runs", [
      { label: project.name, href: "/" },
      ...(filterCase
        ? [{ label: filterCase.name, href: `/cases/${filterCase.id}` }, { label: "Runs" }]
        : [{ label: "Runs" }]),
    ]);
    appEl.innerHTML = `
      <section class="view">
        <div class="journey-banner">
          <div>
            <strong>${filterCase ? `Runs for ${esc(filterCase.name)}` : "Verify-live history"}</strong>
            <p>Step pass/fail with expected ↔ actual diffs.</p>
          </div>
          <div class="btn-row" style="margin:0">
            ${
              filterCase
                ? `<a class="btn btn-primary" data-link href="/cases/${esc(filterCase.id)}">Back to case</a>
                   <a class="btn btn-ghost" data-link href="/runs">All runs</a>`
                : `<a class="btn btn-ghost" data-link href="/">Browse cases</a>`
            }
          </div>
        </div>
        <div class="panel">
          ${
            filtered.length
              ? filtered
                  .map(
                    (r) => `
            <a class="run-row" data-link href="/runs/${esc(r.id)}">
              <span class="tag ${r.status === "failed" ? "fail" : ""}">${esc(r.status)}</span>
              <span class="run-title">${esc(caseName(r.caseId))} · baseline v${esc(r.baselineVersion)}</span>
              <span class="meta">${(r.stepResults || []).length} steps</span>
            </a>`,
                  )
                  .join("")
              : `<div class="empty-card"><strong>No runs yet.</strong>
                  <a class="btn btn-primary" data-link href="${filterCase ? `/cases/${filterCase.id}` : "/"}">Open case</a></div>`
          }
        </div>
      </section>`;
  }

  async function render() {
    await ensureProjectCtx();
    const route = parseRoute();
    if (route.name !== "record") stopPoll();
    diffPayloads.clear();
    try {
      if (route.name === "baseline") await renderBaseline();
      else if (route.name === "hosted") await renderHosted();
      else if (route.name === "record") await renderRecord(route);
      else if (route.name === "case") await renderCase(route.caseId);
      else if (route.name === "runs") await renderRuns(route);
      else await renderCasesHome();
    } catch (err) {
      setChrome(route.name, [{ label: "Error" }]);
      appEl.innerHTML = `<div class="panel"><h3>Couldn’t load</h3><p class="lede">${esc(err.message)}</p><a data-link href="/">Back to cases</a></div>`;
    }
  }

  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-link]");
    if (!a) return;
    const href = a.getAttribute("href");
    if (!href || href.startsWith("http")) return;
    e.preventDefault();
    go(href);
  });

  window.addEventListener("popstate", render);
  render();
})();
