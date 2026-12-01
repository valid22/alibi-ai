/**
 * HTTP client for the Alibi control plane — retry + offline queue.
 */

import {
  envInt,
  isTransientCpError,
  retryWithBackoff,
} from "./backoff.js";
import {
  getOfflineQueue,
  offlineQueueEnabled,
  OfflineQueue,
  type FlushResult,
} from "./offline-queue.js";
import { metrics } from "./observability.js";

export class ControlPlaneClient {
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  private queue: OfflineQueue;
  private queueEnabled: boolean;

  constructor(
    baseUrl: string,
    opts?: {
      timeoutMs?: number;
      maxRetries?: number;
      offlineQueue?: OfflineQueue;
      enableOfflineQueue?: boolean;
    },
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.timeoutMs = opts?.timeoutMs ?? envInt("ALIBI_CP_TIMEOUT_MS", 30_000);
    this.maxRetries = opts?.maxRetries ?? envInt("ALIBI_CP_MAX_RETRIES", 3);
    this.queue = opts?.offlineQueue ?? getOfflineQueue();
    this.queueEnabled =
      opts?.enableOfflineQueue ?? offlineQueueEnabled();
  }

  private url(path: string): string {
    const p = path.startsWith("/") ? path : `/${path}`;
    if (this.baseUrl.endsWith("/api")) return `${this.baseUrl}${p}`;
    return `${this.baseUrl}/api${p}`;
  }

  async rawRequest(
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

  async request(
    method: string,
    path: string,
    opts?: {
      json?: unknown;
      params?: Record<string, string>;
      queueable?: boolean;
    },
  ): Promise<unknown> {
    try {
      const result = await retryWithBackoff(
        () => this.rawRequest(method, path, opts),
        {
          maxRetries: this.maxRetries,
          retryOn: isTransientCpError,
        },
      );
      metrics.incr("alibi.cp.request.ok");
      if (this.queueEnabled && this.queue.length > 0) {
        try {
          await this.flushQueue();
        } catch {
          /* best-effort */
        }
      }
      return result;
    } catch (err) {
      metrics.incr("alibi.cp.request.fail");
      if (opts?.queueable && this.queueEnabled && isTransientCpError(err)) {
        this.queue.enqueue(method, path, opts.json);
        metrics.incr("alibi.cp.offline.enqueued");
        return { queued: true, method, path };
      }
      throw err;
    }
  }

  flushQueue(opts?: { maxItems?: number }): Promise<FlushResult> {
    return this.queue.flush(
      (method, reqPath, jsonBody) =>
        this.rawRequest(method, reqPath, { json: jsonBody }),
      opts,
    );
  }

  get offlinePending(): number {
    return this.queue.length;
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

  reapOrphans(
    projectId?: string,
    body?: { orphanTtlMs?: number },
  ): Promise<unknown> {
    if (projectId) {
      return this.request("POST", `/projects/${projectId}/sandboxes/reap`, {
        json: body ?? {},
      });
    }
    return this.request("POST", "/sandboxes/reap", { json: body ?? {} });
  }

  uploadStep(
    sessionId: string,
    step: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", `/sessions/${sessionId}/steps`, {
      json: step,
      queueable: true,
    });
  }

  stopSession(sessionId: string): Promise<unknown> {
    return this.request("POST", `/sessions/${sessionId}/stop`, {
      json: {},
      queueable: true,
    });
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
      queueable: true,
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
    return this.request("POST", `/runs/${runId}/steps`, {
      json: result,
      queueable: true,
    });
  }

  finishRun(runId: string, status = "passed"): Promise<unknown> {
    return this.request("POST", `/runs/${runId}/finish`, {
      json: { status },
      queueable: true,
    });
  }

  health(): Promise<unknown> {
    return this.request("GET", "/health");
  }
}
