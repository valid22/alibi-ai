/**
 * Alibi control-plane — case-first connected journey.
 * Cases primary; Record authors; Runs/Baseline support; rich expandable steps.
 */
(() => {
  const PROJECT_ID = "demo-coffee";
  const appEl = document.getElementById("app");
  const navEl = document.getElementById("nav");
  const crumbEl = document.getElementById("crumbs");
  const ctxEl = document.getElementById("project-ctx");

  /** @type {{ sessionId: string | null, poll: number | null, lastSteps: any[], suiteId: string | null, caseId: string | null, mode: 'new' | 'rerecord' }} */
  const recordState = {
    sessionId: null,
    poll: null,
    lastSteps: [],
    suiteId: null,
    caseId: null,
    mode: "new",
  };

  const routes = [
    { id: "cases", href: "/", label: "Cases" },
    { id: "record", href: "/record", label: "Record" },
    { id: "baseline", href: "/baseline", label: "Baseline" },
    { id: "runs", href: "/runs", label: "Runs" },
  ];

  function esc(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function pretty(v) {
    if (v === undefined) return "—";
    if (v === null) return "null";
    if (typeof v === "string") return esc(v);
    try {
      return esc(JSON.stringify(v, null, 2));
    } catch {
      return esc(String(v));
    }
  }

  async function api(path, opts) {
    const res = await fetch("/api" + path, opts);
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  function qs() {
    return new URLSearchParams(location.search);
  }

  function parseRoute() {
    const parts = location.pathname.split("/").filter(Boolean);
    const q = qs();
    if (parts[0] === "baseline") return { name: "baseline" };
    if (parts[0] === "record") {
      return {
        name: "record",
        caseId: q.get("caseId") || undefined,
        suiteId: q.get("suiteId") || undefined,
      };
    }
    if (parts[0] === "runs") {
      return {
        name: "runs",
        runId: parts[1],
        caseId: q.get("caseId") || undefined,
      };
    }
    if (parts[0] === "cases" && parts[1]) return { name: "case", caseId: parts[1] };
    return { name: "cases" };
  }

  function go(path) {
    if (location.pathname + location.search !== path) {
      history.pushState({}, "", path);
    }
    render();
  }

  function setChrome(active, crumbs) {
    navEl.innerHTML = routes
      .map((r) => {
        const isActive =
          ((active === "cases" || active === "case") && r.id === "cases") ||
          (active === "baseline" && r.id === "baseline") ||
          (active === "record" && r.id === "record") ||
          (active === "runs" && r.id === "runs");
        return `<a href="${r.href}" data-link class="${isActive ? "active" : ""}">${r.label}</a>`;
      })
      .join("");

    if (crumbEl) {
      crumbEl.innerHTML = (crumbs || [])
        .map((c, i) => {
          const sep = i ? `<span class="crumb-sep">/</span>` : "";
          if (c.href) {
            return `${sep}<a data-link href="${esc(c.href)}">${esc(c.label)}</a>`;
          }
          return `${sep}<span class="crumb-current">${esc(c.label)}</span>`;
        })
        .join("");
    }
  }

  async function ensureProjectCtx() {
    if (!ctxEl || ctxEl.dataset.ready) return;
    try {
      const p = await api(`/projects/${PROJECT_ID}`);
      ctxEl.innerHTML = `<span class="ctx-label">Project</span> <strong>${esc(p.name)}</strong> <span class="ctx-id">${esc(p.id)}</span>`;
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

  function headersBlock(headers) {
    if (!headers || !Object.keys(headers).length) {
      return `<p class="detail-empty">No headers captured</p>`;
    }
    return `<dl class="kv dense">${Object.entries(headers)
      .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`)
      .join("")}</dl>`;
  }

  function observationList(items, kind) {
    if (!items || !items.length) {
      return `<p class="detail-empty">No ${kind}</p>`;
    }
    return items
      .map((m) => {
        const hasBefore = Object.prototype.hasOwnProperty.call(m, "before");
        const hasAfter = Object.prototype.hasOwnProperty.call(m, "after");
        const hasResult = Object.prototype.hasOwnProperty.call(m, "result");
        return `
        <div class="obs">
          <div class="obs-head">
            <span class="tag">${esc(m.plugin)}</span>
            <span class="step-method">${esc(m.op)}</span>
            <span class="obs-target">${esc(m.target)}</span>
          </div>
          ${
            kind === "mutations"
              ? `<div class="obs-diff">
                  <div><span class="diff-label">before</span><pre>${pretty(hasBefore ? m.before : null)}</pre></div>
                  <div><span class="diff-label">after</span><pre>${pretty(hasAfter ? m.after : null)}</pre></div>
                </div>`
              : `<div class="obs-result"><span class="diff-label">result</span><pre>${pretty(hasResult ? m.result : undefined)}</pre></div>`
          }
        </div>`;
      })
      .join("");
  }

  function assertList(assertions, ignores) {
    const a = (assertions || [])
      .map(
        (x) =>
          `<li><code>${esc(x.path)}</code> · ${esc(x.kind)}${x.expected !== undefined ? ` · expected <code>${pretty(x.expected)}</code>` : ""}</li>`,
      )
      .join("");
    const i = (ignores || [])
      .map(
        (x) =>
          `<li><code>${esc(x.path)}</code>${x.reason ? ` · ${esc(x.reason)}` : ""}</li>`,
      )
      .join("");
    return `
      <div class="assert-grid">
        <div>
          <h5>Assertions</h5>
          ${a ? `<ul class="plain">${a}</ul>` : `<p class="detail-empty">None</p>`}
        </div>
        <div>
          <h5>Ignore rules</h5>
          ${i ? `<ul class="plain">${i}</ul>` : `<p class="detail-empty">None</p>`}
        </div>
      </div>`;
  }

  function renderStepCards(steps, opts = {}) {
    if (!steps.length) return null;
    return steps
      .map((s, idx) => {
        const open = opts.openFirst && idx === 0 ? "open" : "";
        const status = s.response?.status;
        return `
      <details class="step" ${open}>
        <summary>
          <span class="step-summary">
            <span class="step-line">
              <span class="step-method">${esc(s.request.method)}</span>
              <span class="step-path">${esc(s.request.path)}</span>
              ${status != null ? `<span class="status-badge">${esc(status)}</span>` : ""}
            </span>
            <span class="step-meta">#${s.order} · mut ${(s.mutations || []).length} · read ${(s.reads || []).length}${(s.assertions || []).length ? ` · ${s.assertions.length} asserts` : ""}</span>
          </span>
          <span class="step-chev" aria-hidden="true"></span>
        </summary>
        <div class="step-detail">
          <div class="detail-grid">
            <section>
              <h4>Request</h4>
              <dl class="kv dense">
                <dt>Method</dt><dd>${esc(s.request.method)}</dd>
                <dt>Path</dt><dd class="mono">${esc(s.request.path)}</dd>
              </dl>
              <h5>Headers</h5>
              ${headersBlock(s.request.headers)}
              <h5>Body</h5>
              <pre class="code-block">${pretty(s.request.body)}</pre>
            </section>
            <section>
              <h4>Response</h4>
              ${
                s.response
                  ? `<dl class="kv dense"><dt>Status</dt><dd>${esc(s.response.status)}</dd></dl>
                     <h5>Body</h5>
                     <pre class="code-block">${pretty(s.response.body)}</pre>`
                  : `<p class="detail-empty">No response captured</p>`
              }
            </section>
          </div>
          <section class="detail-section">
            <h4>SQL / Redis mutations</h4>
            ${observationList(s.mutations, "mutations")}
          </section>
          <section class="detail-section">
            <h4>In-span reads</h4>
            ${observationList(s.reads, "reads")}
          </section>
          ${opts.showAsserts ? `<section class="detail-section">${assertList(s.assertions, s.ignoreRules)}</section>` : ""}
        </div>
      </details>`;
      })
      .join("");
  }

  function timelineHtml(status, steps, emptyKind, opts = {}) {
    const cards = renderStepCards(steps, {
      showAsserts: emptyKind === "case" || opts.showAsserts,
      openFirst: opts.openFirst,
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
      return `<div class="empty-card quiet">
        <strong>Listening for inbound APIs.</strong>
        <p>Drive staging with <code>x-alibi-sandbox</code> — each call becomes an expandable step.</p>
      </div>`;
    }
    if (status === "stopped") {
      return `<div class="empty-card">
        <strong>Recording stopped.</strong>
        <p>Save as a case when wired, or start again to capture steps.</p>
      </div>`;
    }
    return `<div class="empty-card quiet">
      <strong>Author a case.</strong>
      <p>Start recording, exercise the API, then save the path as a living contract.</p>
    </div>`;
  }

  async function renderCasesHome() {
    const [projects, suites, cases, baselines] = await Promise.all([
      api("/projects"),
      api(`/projects/${PROJECT_ID}/suites`),
      api(`/projects/${PROJECT_ID}/cases`),
      api(`/projects/${PROJECT_ID}/baselines`),
    ]);
    const p = projects[0];
    const active = baselines.find((b) => b.id === p.activeBaselineId);
    const suiteName = (id) => suites.find((s) => s.id === id)?.name || "suite";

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
        <p>Living contracts of API side effects. Open a case for its step timeline, record to author, run to verify-live.</p>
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
          <h3>Suite · ${esc(suite?.name || suiteName(suiteId))}</h3>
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
                <div class="case-tags">${(c.tags || [])
                  .map((t) => `<span class="tag">${esc(t)}</span>`)
                  .join("")}</div>
              </div>
              <div class="case-row-aside">
                <span class="step-count">${(c.steps || []).length} steps</span>
                <span class="chev" aria-hidden="true">→</span>
              </div>
            </a>`,
                  )
                  .join("")
              : `<div class="empty-card">
                  <strong>No cases in this suite.</strong>
                  <p>Record a path to create the first living contract here.</p>
                  <a class="btn btn-primary" data-link href="/record?suiteId=${esc(suiteId)}">Record new case</a>
                </div>`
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
    const failed = caseRuns.find((r) => r.status === "failed");
    const recordHref = `/record?caseId=${encodeURIComponent(c.id)}&suiteId=${encodeURIComponent(c.suiteId)}`;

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
          <div class="btn-row stacked">
            <a class="btn btn-primary" data-link href="/runs?caseId=${esc(c.id)}${failed ? "" : ""}">Run verify-live</a>
            <a class="btn btn-ghost" data-link href="${esc(recordHref)}">Re-record · author</a>
            <button class="btn btn-ghost" type="button" disabled title="TODO">Approve golden</button>
          </div>
          <p class="stub-note">Verify-live execution is stubbed — opens runs for this case. Approve wiring TODO.</p>
          ${
            caseRuns.length
              ? `<div class="side-runs">
                  <div class="label">Recent runs</div>
                  ${caseRuns
                    .slice(0, 3)
                    .map(
                      (r) =>
                        `<a class="mini-run" data-link href="/runs/${esc(r.id)}"><span class="tag ${r.status === "failed" ? "fail" : ""}">${esc(r.status)}</span> baseline v${esc(r.baselineVersion)}</a>`,
                    )
                    .join("")}
                </div>`
              : `<div class="empty-card quiet small">
                  <strong>No runs yet.</strong>
                  <p>Verify-live against this case to surface drift.</p>
                </div>`
          }
        </aside>
        <div class="case-hero">
          <div class="record-hero-head">
            <div>
              <h2 class="timeline-heading">Step timeline</h2>
              <p>Expand a step for full request/response and SQL/Redis mutations &amp; reads.</p>
            </div>
            <a data-link href="/">All cases</a>
          </div>
          <div class="timeline">
            ${timelineHtml("idle", c.steps || [], "case", { recordHref, openFirst: true })}
          </div>
        </div>
      </section>`;
  }

  async function renderBaseline() {
    const [project, baselines, cases] = await Promise.all([
      api(`/projects/${PROJECT_ID}`),
      api(`/projects/${PROJECT_ID}/baselines`),
      api(`/projects/${PROJECT_ID}/cases`),
    ]);
    const active = baselines.find((b) => b.id === project.activeBaselineId) || baselines[0];
    const pinned = cases.filter((c) => c.baselineVersion === active?.version);

    setChrome("baseline", [
      { label: project.name, href: "/" },
      { label: "Baseline" },
    ]);

    appEl.innerHTML = `
      <section class="view">
        <div class="journey-banner">
          <div>
            <strong>Project context for cases</strong>
            <p>Cases pin a baseline version. Restore before verify-live — not shared human staging.</p>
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
            <button class="btn btn-primary" type="button" disabled title="TODO">Capture</button>
            <button class="btn btn-ghost" type="button" disabled title="TODO">Restore sandbox</button>
          </div>
          <p class="stub-note">Capture / restore wiring is stubbed.</p>
        </div>
        ${
          pinned.length
            ? `<div class="panel">
                <h3>Cases on this baseline</h3>
                <div class="case-list tight">
                  ${pinned
                    .map(
                      (c) =>
                        `<a class="case-row compact" data-link href="/cases/${esc(c.id)}"><strong>${esc(c.name)}</strong><span class="step-count">${(c.steps || []).length} steps</span></a>`,
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }
        <div class="panel">
          <h3>Versions</h3>
          <ul class="baseline-versions">
            ${baselines
              .map(
                (b) => `
              <li>
                <span>v${b.version} · ${esc(b.label || "unnamed")}</span>
                ${b.id === project.activeBaselineId ? '<span class="tag">Active</span>' : '<span class="tag muted">Stored</span>'}
              </li>`,
              )
              .join("")}
          </ul>
        </div>
      </section>`;
  }

  function bindRecordControls() {
    const startBtn = document.getElementById("start");
    const stopBtn = document.getElementById("stop");
    const statusEl = document.getElementById("rec-status");
    const timeline = document.getElementById("timeline");

    const paint = (status, steps) => {
      statusEl.className = "status-chip" + (status === "recording" ? " recording" : "");
      statusEl.innerHTML = `<span class="dot"></span><span>${
        recordState.sessionId
          ? `Session ${esc(recordState.sessionId.slice(0, 8))} · ${esc(status)}`
          : "Idle · ready to author"
      }</span>`;
      timeline.innerHTML = timelineHtml(status, steps || [], "record", { openFirst: true });
      startBtn.disabled = status === "recording";
      stopBtn.disabled = status !== "recording";
    };

    const refresh = async () => {
      if (!recordState.sessionId) return;
      const data = await api("/sessions/" + recordState.sessionId);
      recordState.lastSteps = data.steps || [];
      paint(data.status, recordState.lastSteps);
    };

    startBtn.onclick = async () => {
      const body = recordState.suiteId ? JSON.stringify({ suiteId: recordState.suiteId }) : "{}";
      const data = await api(`/projects/${PROJECT_ID}/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      recordState.sessionId = data.id;
      window.__alibiSessionId = data.id;
      recordState.lastSteps = [];
      paint("recording", []);
      stopPoll();
      recordState.poll = window.setInterval(refresh, 1000);
    };

    stopBtn.onclick = async () => {
      if (!recordState.sessionId) return;
      await api("/sessions/" + recordState.sessionId + "/stop", { method: "POST" });
      stopPoll();
      await refresh();
    };

    if (recordState.sessionId) {
      api("/sessions/" + recordState.sessionId).then((data) => {
        paint(data.status, data.steps || []);
        if (data.status === "recording" && !recordState.poll) {
          recordState.poll = window.setInterval(refresh, 1000);
        }
      });
    } else {
      paint("idle", []);
    }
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

    const targetCase = recordState.caseId
      ? cases.find((c) => c.id === recordState.caseId)
      : null;

    setChrome("record", [
      { label: project.name, href: "/" },
      ...(targetCase
        ? [
            {
              label: suites.find((s) => s.id === targetCase.suiteId)?.name || "suite",
              href: "/",
            },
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
              ? `<div class="target-case">
                  <span class="label">Case</span>
                  <a data-link href="/cases/${esc(targetCase.id)}">${esc(targetCase.name)}</a>
                  <p class="stub-note" style="margin-top:0.35rem">Recording replaces the path when save is wired.</p>
                </div>`
              : `<p class="stub-note" style="margin-top:0">New case in the selected suite.</p>`
          }
          <label class="field">
            <span class="label">Suite</span>
            <select id="suite-select" ${targetCase ? "disabled" : ""}>
              ${suites
                .map(
                  (s) =>
                    `<option value="${esc(s.id)}" ${s.id === recordState.suiteId ? "selected" : ""}>${esc(s.name)}</option>`,
                )
                .join("")}
            </select>
          </label>
          <div id="rec-status" class="status-chip"><span class="dot"></span><span>Idle</span></div>
          <div class="btn-row" style="margin-top:0">
            <button class="btn btn-primary" id="start" type="button">Start</button>
            <button class="btn btn-ghost" id="stop" type="button" disabled>Stop</button>
          </div>
          <button class="btn btn-ghost" type="button" disabled title="TODO" style="margin-top:0.55rem;width:100%">
            ${targetCase ? "Save as new case version" : "Save as case"}
          </button>
          <p class="stub-note">Mark traffic with <code>x-alibi-sandbox</code>. Expand steps for full API + mutation detail.</p>
          <p class="stub-note">${
            targetCase
              ? `<a data-link href="/cases/${esc(targetCase.id)}">Back to case</a>`
              : `<a data-link href="/">Browse cases</a>`
          }</p>
        </aside>
        <div class="record-hero">
          <div class="record-hero-head">
            <div>
              <h1>Recording timeline</h1>
              <p>Captured steps become the case contract — open each for headers, body, and SQL/Redis diffs.</p>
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
              <details class="step run-step" ${!sr.passed ? "open" : ""}>
                <summary>
                  <span class="step-summary">
                    <span class="step-line">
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
                    <div class="diff-block">
                      <strong>${esc(d.plugin)} · ${esc(d.target)}</strong>
                      <div>${esc(d.message)}</div>
                      <div class="obs-diff" style="margin-top:0.5rem">
                        <div><span class="diff-label">expected</span><pre>${pretty(d.expected)}</pre></div>
                        <div><span class="diff-label">actual</span><pre>${pretty(d.actual)}</pre></div>
                      </div>
                    </div>`,
                    )
                    .join("") || `<p class="detail-empty">No diffs</p>`}
                  ${
                    step
                      ? `<section class="detail-section"><h4>Case step mutations</h4>${observationList(step.mutations, "mutations")}</section>`
                      : ""
                  }
                </div>
              </details>`;
              })
              .join("")}
            <p class="stub-note">Verify-live execution not wired — sample run. Resolve drift on the case via approve or re-record.</p>
          </div>
        </section>`;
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
            <p>Each run is a case execution — step pass/fail with mutation diffs.</p>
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
              : `<div class="empty-card">
                  <strong>No runs${filterCase ? " for this case" : ""} yet.</strong>
                  <p>${filterCase ? "Open the case and run verify-live when wired." : "Open a case to run verify-live against its contract."}</p>
                  <a class="btn btn-primary" data-link href="${filterCase ? `/cases/${filterCase.id}` : "/"}">${filterCase ? "Open case" : "Browse cases"}</a>
                </div>`
          }
        </div>
      </section>`;
  }

  async function render() {
    await ensureProjectCtx();
    const route = parseRoute();
    if (route.name !== "record") stopPoll();
    try {
      if (route.name === "baseline") await renderBaseline();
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
