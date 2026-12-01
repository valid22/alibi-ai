/**
 * HTTP client for the Alibi control plane.
 */

export class ControlPlaneClient {
  baseUrl: string;
  timeoutMs: number;

  constructor(baseUrl: string, opts?: { timeoutMs?: number }) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.timeoutMs = opts?.timeoutMs ?? 30_000;
  }

  private url(path: string): string {
    const p = path.startsWith("/") ? path : `/${path}`;
    if (this.baseUrl.endsWith("/api")) return `${this.baseUrl}${p}`;
    return `${this.baseUrl}/api${p}`;
  }

  async request(
    method: string,
    path: string,
    opts?: { json?: unknown; params?: Record<string, string> },
  ): Promise<unknown> {
    let url = this.url(path);
    if (opts?.params) {
      const qs = new URLSearchParams(opts.params).toString();
      if (qs) url += `?${qs}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        signal: controller.signal,
        headers:
          opts?.json !== undefined
            ? { "content-type": "application/json" }
            : undefined,
        body: opts?.json !== undefined ? JSON.stringify(opts.json) : undefined,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(
          `control-plane ${method} ${path} -> ${res.status} ${text.slice(0, 500)}`,
        );
      }
      if (res.status === 204) return null;
      const text = await res.text();
      if (!text) return null;
      return JSON.parse(text);
    } finally {
      clearTimeout(timer);
    }
  }

  startSession(
    projectId: string,
    body?: {
      suiteId?: string;
      isolationMode?: string;
      recorder?: string;
    },
  ): Promise<Record<string, unknown>> {
    return this.request("POST", `/projects/${projectId}/sessions`, {
      json: body ?? {},
    }) as Promise<Record<string, unknown>>;
  }

  getSandbox(sandboxId: string): Promise<Record<string, unknown>> {
    return this.request("GET", `/sandboxes/${sandboxId}`) as Promise<
      Record<string, unknown>
    >;
  }

  listSandboxes(projectId: string): Promise<unknown> {
    return this.request("GET", `/projects/${projectId}/sandboxes`);
  }

  warmPool(projectId: string): Promise<unknown> {
    return this.request("POST", `/projects/${projectId}/sandboxes/warm`, {
      json: {},
    });
  }

  uploadStep(
    sessionId: string,
    step: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", `/sessions/${sessionId}/steps`, { json: step });
  }

  stopSession(sessionId: string): Promise<unknown> {
    return this.request("POST", `/sessions/${sessionId}/stop`, { json: {} });
  }

  saveCase(
    sessionId: string,
    body: { name: string; suiteId?: string; tags?: string[] },
  ): Promise<unknown> {
    return this.request("POST", `/sessions/${sessionId}/save-case`, {
      json: body,
    });
  }

  getCase(caseId: string): Promise<Record<string, unknown>> {
    return this.request("GET", `/cases/${caseId}`) as Promise<
      Record<string, unknown>
    >;
  }

  async getActiveBaseline(
    projectId: string,
  ): Promise<Record<string, unknown> | null> {
    const data = await this.request("GET", `/projects/${projectId}/baselines`);
    if (!Array.isArray(data) || !data.length) return null;
    const project = (await this.request(
      "GET",
      `/projects/${projectId}`,
    )) as Record<string, unknown> | null;
    const activeId = project?.activeBaselineId;
    if (activeId) {
      for (const b of data as Array<Record<string, unknown>>) {
        if (b.id === activeId) return b;
      }
    }
    return data[0] as Record<string, unknown>;
  }

  captureBaseline(
    projectId: string,
    body: {
      label?: string;
      schemaFingerprint?: string;
      storageRefs?: Record<string, unknown>;
      snapshot?: Record<string, unknown>;
    },
  ): Promise<unknown> {
    return this.request("POST", `/projects/${projectId}/baselines`, {
      json: {
        label: body.label,
        schemaFingerprint: body.schemaFingerprint,
        storageRefs: body.storageRefs ?? {},
        snapshot: body.snapshot ?? {},
      },
    });
  }

  startRun(
    projectId: string,
    body: { caseId: string; baselineVersion?: number },
  ): Promise<unknown> {
    return this.request("POST", `/projects/${projectId}/runs`, {
      json: { ...body, mode: "verify" },
    });
  }

  reportStepResult(
    runId: string,
    result: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", `/runs/${runId}/steps`, { json: result });
  }

  finishRun(runId: string, status = "passed"): Promise<unknown> {
    return this.request("POST", `/runs/${runId}/finish`, {
      json: { status },
    });
  }

  health(): Promise<unknown> {
    return this.request("GET", "/health");
  }
}
