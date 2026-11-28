/**
 * Alibi control-plane — case-first UX (path routes).
 * Workspace → Project → Suite → Case (primary) → Steps; Baseline + Runs support.
 */
(() => {
  const PROJECT_ID = "demo-coffee";
  const appEl = document.getElementById("app");
  const navEl = document.getElementById("nav");

  /** @type {{ sessionId: string | null, poll: number | null, lastSteps: any[], suiteId: string | null }} */
  const recordState = {
    sessionId: null,
    poll: null,
    lastSteps: [],
    suiteId: null,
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

  async function api(path, opts) {
    const res = await fetch("/api" + path, opts);
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }

  function parseRoute() {
    const parts = location.pathname.split("/").filter(Boolean);
    if (parts[0] === "baseline") return { name: "baseline" };
    if (parts[0] === "record") return { name: "record" };
    if (parts[0] === "runs") return { name: "runs", runId: parts[1] };
    if (parts[0] === "cases" && parts[1]) return { name: "case", caseId: parts[1] };
    return { name: "cases" };
  }

  function go(path) {
    if (location.pathname !== path) {
      history.pushState({}, "", path);
    }
    render();
  }

  function setNav(active) {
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
  }

  function stopPoll() {
    if (recordState.poll) {
      clearInterval(recordState.poll);
      recordState.poll = null;
    }
  }

  function renderStepCards(steps, opts = {}) {
    if (!steps.length) return null;
    return steps
      .map((s) => {
        const assertLine =
          opts.showAsserts &&
          ` · ${(s.assertions || []).length} asserts · ${(s.ignoreRules || []).length} ignores`;
        return `
      <article class="step">
        <div class="step-line">
          <span class="step-method">${esc(s.request.method)}</span>
          <span class="step-path">${esc(s.request.path)}</span>
        </div>
        <div class="step-meta">#${s.order} · mutations ${(s.mutations || []).length} · reads ${(s.reads || []).length}${assertLine || ""}</div>
      </article>`;
      })
      .join("");
  }

  function timelineHtml(status, steps, emptyKind) {
    const cards = renderStepCards(steps, { showAsserts: emptyKind === "case" });
    if (cards) return cards;
    if (emptyKind === "case") {
      return `<p class="timeline-empty"><strong>No steps in this case yet.</strong> Use Record to author the path, then save as a case.</p>`;
    }
    if (status === "recording") {
      return `<p class="timeline-empty"><strong>Listening.</strong> Drive the target app with the sandbox header — each inbound API becomes a step in the case you’re authoring.</p>`;
    }
    if (status === "stopped") {
      return `<p class="timeline-empty"><strong>Recording stopped.</strong> Save as a case when upload is wired, or start again.</p>`;
    }
    return `<p class="timeline-empty"><strong>Author a case.</strong> Start recording, exercise staging with <span class="step-method" style="display:inline">x-alibi-sandbox</span>, then save the path as a test case.</p>`;
  }

  async function renderCasesHome() {
    const [projects, suites, cases] = await Promise.all([
      api("/projects"),
      api(`/projects/${PROJECT_ID}/suites`),
      api(`/projects/${PROJECT_ID}/cases`),
    ]);
    const p = projects[0];
    const suiteName = (id) => suites.find((s) => s.id === id)?.name || "suite";

    const bySuite = new Map();
    for (const s of suites) bySuite.set(s.id, []);
    for (const c of cases) {
      if (!bySuite.has(c.suiteId)) bySuite.set(c.suiteId, []);
      bySuite.get(c.suiteId).push(c);
    }

    appEl.innerHTML = `
      <section class="view hero">
        <p class="brand-hero">Alibi<em>.AI</em></p>
        <h2>Your test cases</h2>
        <p>Living contracts of API side effects — organized by project and suite. Open a case for its step timeline; record to author a new one.</p>
      </section>

      <div class="home-toolbar">
        <div class="project-context">
          <span class="label">Project</span>
          <strong>${esc(p?.name ?? PROJECT_ID)}</strong>
          <span class="meta">${esc(p?.id)}</span>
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
          <span class="meta">${suiteCases.length} case${suiteCases.length === 1 ? "" : "s"}</span>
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
              : `<div class="panel quiet"><p class="lede" style="margin:0">No cases in this suite yet. <a data-link href="/record">Record</a> to author one.</p></div>`
          }
        </div>`;
        })
        .join("")}
    `;
  }

  async function renderCase(caseId) {
    const [c, suites] = await Promise.all([
      api("/cases/" + caseId),
      api(`/projects/${PROJECT_ID}/suites`),
    ]);
    const suite = suites.find((s) => s.id === c.suiteId);
    appEl.innerHTML = `
      <section class="view case-layout">
        <aside class="case-side">
          <div class="label">Case</div>
          <h1 class="case-title">${esc(c.name)}</h1>
          <p class="case-sub">${esc(suite?.name || "suite")} · ${esc(c.projectId)}</p>
          <dl class="kv compact">
            <dt>Case</dt><dd>v${c.caseVersion}</dd>
            <dt>Baseline</dt><dd>v${c.baselineVersion}</dd>
            <dt>Owner</dt><dd>${esc(c.owner || "—")}</dd>
            <dt>Fingerprint</dt><dd>${esc(c.schemaFingerprint || "—")}</dd>
          </dl>
          <div class="case-tags" style="margin:0.85rem 0">
            ${(c.tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}
          </div>
          <div class="btn-row">
            <button class="btn btn-primary" type="button" disabled title="TODO">Approve</button>
            <a class="btn btn-ghost" data-link href="/record">Re-record</a>
          </div>
          <p class="stub-note">Approve updates the golden; re-record authors a new path via Record.</p>
          <p class="stub-note"><a data-link href="/runs">Runs</a> · <a data-link href="/baseline">Baseline</a></p>
        </aside>
        <div class="case-hero">
          <div class="record-hero-head">
            <div>
              <h2 class="timeline-heading">Step timeline</h2>
              <p>One inbound API = one step. Assertions and ignore rules live on the case.</p>
            </div>
            <a data-link href="/">All cases</a>
          </div>
          <div class="timeline">
            ${timelineHtml("idle", c.steps || [], "case")}
          </div>
        </div>
      </section>`;
  }

  async function renderBaseline() {
    const [project, baselines] = await Promise.all([
      api(`/projects/${PROJECT_ID}`),
      api(`/projects/${PROJECT_ID}/baselines`),
    ]);
    const active = baselines.find((b) => b.id === project.activeBaselineId) || baselines[0];
    appEl.innerHTML = `
      <section class="view">
        <div class="section-head" style="margin-top:0">
          <h3>Baseline</h3>
          <a data-link href="/">Back to cases</a>
        </div>
        <div class="panel">
          <h3>Supports your cases</h3>
          <p class="lede">Cases pin a baseline version. Reset sandbox before verify-live — not shared human staging.</p>
          <dl class="kv">
            <dt>Version</dt><dd>v${esc(active?.version)}</dd>
            <dt>Label</dt><dd>${esc(active?.label || "—")}</dd>
            <dt>Fingerprint</dt><dd>${esc(active?.schemaFingerprint || "—")}</dd>
            <dt>SQL ref</dt><dd>${esc(active?.storageRefs?.sql || "—")}</dd>
            <dt>Redis ref</dt><dd>${esc(active?.storageRefs?.redis || "—")}</dd>
          </dl>
          <div class="btn-row">
            <button class="btn btn-primary" type="button" disabled title="TODO">Capture</button>
            <button class="btn btn-ghost" type="button" disabled title="TODO">Restore</button>
          </div>
          <p class="stub-note">Capture / restore wiring is stubbed.</p>
        </div>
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
      timeline.innerHTML = timelineHtml(status, steps || [], "record");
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

  async function renderRecord() {
    const [project, suites] = await Promise.all([
      api(`/projects/${PROJECT_ID}`),
      api(`/projects/${PROJECT_ID}/suites`),
    ]);
    if (!recordState.suiteId && suites[0]) recordState.suiteId = suites[0].id;

    appEl.innerHTML = `
      <section class="view record-layout">
        <aside class="record-side">
          <div class="label">Author a case</div>
          <p class="project-name">${esc(project.name)}</p>
          <label class="field">
            <span class="label">Suite</span>
            <select id="suite-select">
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
          <button class="btn btn-ghost" type="button" disabled title="TODO" style="margin-top:0.55rem;width:100%">Save as case</button>
          <p class="stub-note">Record captures the path; saving as a case is TODO. Mark traffic with <code>x-alibi-sandbox</code>.</p>
          <p class="stub-note"><a data-link href="/">Browse cases</a></p>
        </aside>
        <div class="record-hero">
          <div class="record-hero-head">
            <div>
              <h1>Recording timeline</h1>
              <p>Steps you capture become the case’s contract — mutations, reads, and later asserts.</p>
            </div>
          </div>
          <div id="timeline" class="timeline"></div>
        </div>
      </section>`;

    document.getElementById("suite-select").onchange = (e) => {
      recordState.suiteId = e.target.value;
    };
    bindRecordControls();
  }

  async function renderRuns(runId) {
    const [runs, cases] = await Promise.all([
      api(`/runs?projectId=${PROJECT_ID}`),
      api(`/projects/${PROJECT_ID}/cases`),
    ]);
    const caseName = (id) => cases.find((c) => c.id === id)?.name || id;

    if (runId) {
      const run = await api("/runs/" + runId);
      appEl.innerHTML = `
        <section class="view">
          <div class="section-head" style="margin-top:0">
            <h3>Run · case result</h3>
            <a data-link href="/runs">All runs</a>
          </div>
          <div class="panel">
            <h3>${esc(run.status)} · verify-live</h3>
            <p class="lede"><a data-link href="/cases/${esc(run.caseId)}">${esc(caseName(run.caseId))}</a> · baseline v${esc(run.baselineVersion)}</p>
            ${(run.stepResults || [])
              .map(
                (sr) => `
              <div class="run-row" style="cursor:default">
                <span class="tag ${sr.passed ? "" : "fail"}">${sr.passed ? "pass" : "fail"}</span>
                <span class="run-title" style="font-family:var(--font-mono);font-size:0.85rem">${esc(sr.stepId.slice(0, 8))}…</span>
                <span class="meta">${(sr.diffs || []).length} diffs</span>
              </div>
              ${(sr.diffs || [])
                .map(
                  (d) => `
                <div class="diff-block">${esc(d.plugin)} · ${esc(d.target)}<br/>${esc(d.message)}</div>`,
                )
                .join("")}`,
              )
              .join("")}
            <p class="stub-note">Verify-live not wired — sample data. Resolve on the <a data-link href="/cases/${esc(run.caseId)}">case</a>.</p>
          </div>
        </section>`;
      return;
    }

    appEl.innerHTML = `
      <section class="view">
        <div class="section-head" style="margin-top:0">
          <h3>Runs</h3>
          <a data-link href="/">Back to cases</a>
        </div>
        <div class="panel">
          <h3>Verify-live against cases</h3>
          <p class="lede">Each run is a case execution — step pass/fail and diffs.</p>
          ${
            runs
              .map(
                (r) => `
            <a class="run-row" data-link href="/runs/${esc(r.id)}">
              <span class="tag ${r.status === "failed" ? "fail" : ""}">${esc(r.status)}</span>
              <span class="run-title">${esc(caseName(r.caseId))} · baseline v${esc(r.baselineVersion)}</span>
              <span class="meta">${(r.stepResults || []).length} steps</span>
            </a>`,
              )
              .join("") || '<p class="timeline-empty">No runs yet.</p>'
          }
        </div>
      </section>`;
  }

  async function render() {
    const route = parseRoute();
    setNav(route.name);
    if (route.name !== "record") stopPoll();
    try {
      if (route.name === "baseline") await renderBaseline();
      else if (route.name === "record") await renderRecord();
      else if (route.name === "case") await renderCase(route.caseId);
      else if (route.name === "runs") await renderRuns(route.runId);
      else await renderCasesHome();
    } catch (err) {
      appEl.innerHTML = `<div class="panel"><h3>Couldn’t load</h3><p class="lede">${esc(err.message)}</p></div>`;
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
