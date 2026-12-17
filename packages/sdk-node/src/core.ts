/**
 * Alibi Express middleware — record & verify modes (parity with Python SDK).
 */

import { randomUUID } from "node:crypto";
import type { RequestHandler, Request, Response, NextFunction } from "express";
import type { AlibiMode } from "@alibi/domain";
import type {
  AlibiPlugin,
  ObserveResult,
  SandboxBinding,
  SnapshotHandle,
  SpanContext,
} from "@alibi/plugin-contract";
import {
  runWithSandboxAsync,
  runWithSpanAsync,
  sandboxBindingFromApi,
} from "@alibi/plugin-contract";
import { ControlPlaneClient } from "./client.js";
import {
  metrics,
  recordRecordLatency,
  recordRestore,
  withSpan,
} from "./observability.js";
import { redactHeaders, redactValue } from "./redaction.js";

export interface AlibiInitOptions {
  project: string;
  plugins?: AlibiPlugin[];
  controlPlaneUrl?: string;
  sandboxHeader?: string;
  sessionId?: string;
  runId?: string;
  caseId?: string;
  sandboxId?: string;
  /** Fail-closed: require sandbox header in record/verify (default on). */
  failClosed?: boolean;
  /** Redact secrets/PII from uploaded step bodies (default on). */
  redact?: boolean;
  /** Path prefixes that skip middleware (HTML/static). API routes stay fail-closed. */
  publicPaths?: string[];
}

function parsePublicPaths(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .replace(/,/g, ":")
    .split(":")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (p.startsWith("/") ? p : `/${p}`));
}

export function isPublicPath(path: string, publicPaths: string[]): boolean {
  for (const prefix of publicPaths) {
    if (prefix === "/") {
      if (path === "/") return true;
      continue;
    }
    const normalized = prefix.replace(/\/$/, "") || "/";
    if (path === normalized || path.startsWith(`${normalized}/`)) return true;
  }
  return false;
}

export interface AlibiHandle {
  init(options: AlibiInitOptions): void;
  middleware(): RequestHandler;
  getMode(req?: Request): AlibiMode;
  resetVerifyState(): void;
  client(): ControlPlaneClient | null;
  captureBaseline(opts?: {
    label?: string;
  }): Promise<Record<string, SnapshotHandle>>;
  readonly options: AlibiInitOptions | null;
}

function resolveMode(raw?: string): AlibiMode {
  if (raw === "record" || raw === "verify" || raw === "off") return raw;
  return "off";
}

function envFlag(name: string, defaultOn: boolean): boolean {
  const raw = process.env[name];
  if (raw == null) return defaultOn;
  return !["0", "false", "False"].includes(raw);
}

function applyIgnores(
  obs: ObserveResult,
  rules: Array<{ path?: string }>,
): ObserveResult {
  const volatile = new Set([
    "created_at",
    "createdAt",
    "updated_at",
    "updatedAt",
  ]);
  const stripId = rules.some((r) => (r.path ?? "").includes("id"));
  const clone = structuredClone(obs) as ObserveResult;

  const scrub = (val: unknown): void => {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>;
      for (const vk of Object.keys(obj)) {
        if (volatile.has(vk)) delete obj[vk];
        if (vk === "id" && stripId) delete obj[vk];
      }
    } else if (Array.isArray(val)) {
      for (const row of val) scrub(row);
    }
  };

  for (const item of clone.mutations ?? []) {
    scrub(item.before);
    scrub(item.after);
  }
  for (const item of clone.reads ?? []) {
    scrub(item.result);
  }
  return clone;
}

class Alibi implements AlibiHandle {
  options: AlibiInitOptions | null = null;
  private _client: ControlPlaneClient | null = null;
  private verifyStepCounter = 0;
  private baselineRestoredForRun: string | null = null;
  private caseCache: { id: string; steps: Array<Record<string, unknown>> } | null =
    null;
  private baselineHandles: Record<string, SnapshotHandle> = {};
  private sandboxCache = new Map<string, SandboxBinding>();

  init(options: AlibiInitOptions): void {
    const failClosed =
      options.failClosed ?? envFlag("ALIBI_FAIL_CLOSED", true);
    const redact = options.redact ?? envFlag("ALIBI_REDACT", true);
    const publicPaths =
      options.publicPaths ?? parsePublicPaths(process.env.ALIBI_PUBLIC_PATHS);
    this.options = {
      ...options,
      sandboxHeader:
        options.sandboxHeader ??
        process.env.ALIBI_SANDBOX_HEADER ??
        "x-alibi-sandbox",
      controlPlaneUrl:
        options.controlPlaneUrl ?? process.env.ALIBI_CONTROL_PLANE_URL,
      sessionId: options.sessionId ?? process.env.ALIBI_SESSION_ID,
      runId: options.runId ?? process.env.ALIBI_RUN_ID,
      caseId: options.caseId ?? process.env.ALIBI_CASE_ID,
      sandboxId: options.sandboxId ?? process.env.ALIBI_SANDBOX_ID,
      failClosed,
      redact,
      publicPaths,
    };
    this._client = null;
    this.verifyStepCounter = 0;
    this.baselineRestoredForRun = null;
    this.caseCache = null;
    this.sandboxCache.clear();
  }

  resetVerifyState(): void {
    this.verifyStepCounter = 0;
    this.baselineRestoredForRun = null;
    this.caseCache = null;
  }

  getMode(req?: Request): AlibiMode {
    if (req && this.options) {
      const header = this.options.sandboxHeader ?? "x-alibi-sandbox";
      if (req.header(header)) {
        const override = req.header("x-alibi-mode");
        if (
          override === "off" ||
          override === "record" ||
          override === "verify"
        ) {
          return override;
        }
      }
    }
    return resolveMode(process.env.ALIBI_MODE);
  }

  client(): ControlPlaneClient | null {
    if (!this.options?.controlPlaneUrl) return null;
    if (!this._client) {
      this._client = new ControlPlaneClient(this.options.controlPlaneUrl);
    }
    return this._client;
  }

  private sessionId(req: Request): string | undefined {
    return (
      req.header("x-alibi-session-id") ??
      this.options?.sessionId ??
      process.env.ALIBI_SESSION_ID
    );
  }

  private runId(req: Request): string | undefined {
    return (
      req.header("x-alibi-run-id") ??
      this.options?.runId ??
      process.env.ALIBI_RUN_ID
    );
  }

  private caseId(req: Request): string | undefined {
    return (
      req.header("x-alibi-case-id") ??
      this.options?.caseId ??
      process.env.ALIBI_CASE_ID
    );
  }

  private sandboxId(req: Request): string | undefined {
    return (
      req.header("x-alibi-sandbox-id") ??
      this.options?.sandboxId ??
      process.env.ALIBI_SANDBOX_ID
    );
  }

  async resolveSandbox(
    sandboxId: string | undefined,
  ): Promise<SandboxBinding | undefined> {
    if (!sandboxId) return undefined;
    const cached = this.sandboxCache.get(sandboxId);
    if (cached) return cached;
    const client = this.client();
    if (!client) return undefined;
    try {
      const payload = await client.getSandbox(sandboxId);
      const binding = sandboxBindingFromApi(payload);
      this.sandboxCache.set(sandboxId, binding);
      return binding;
    } catch (err) {
      console.error("alibi failed to resolve sandbox", sandboxId, err);
      return undefined;
    }
  }

  middleware(): RequestHandler {
    return (req: Request, res: Response, next: NextFunction) => {
      void this.handleRequest(req, res, next);
    };
  }

  private async handleRequest(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const mode = this.getMode(req);
    if (mode === "off" || !this.options) {
      next();
      return;
    }

    if (isPublicPath(req.path, this.options.publicPaths ?? [])) {
      next();
      return;
    }

    const header = this.options.sandboxHeader ?? "x-alibi-sandbox";
    const isSandbox = Boolean(req.header(header));
    if (!isSandbox) {
      const allowUnmarked =
        !this.options.failClosed ||
        (mode === "record" && process.env.ALIBI_RECORD_ALL === "1");
      if (!allowUnmarked) {
        metrics.incr("alibi.sandbox.rejected");
        res.status(403).json({
          error: "sandbox header required (fail-closed)",
          header,
          mode,
        });
        return;
      }
      next();
      return;
    }

    const sandboxId = this.sandboxId(req);
    const binding = await this.resolveSandbox(sandboxId);
    if (
      this.options.failClosed &&
      sandboxId &&
      !binding &&
      this.client()
    ) {
      metrics.incr("alibi.sandbox.unresolved");
      res.status(403).json({
        error: "sandbox id could not be resolved (fail-closed)",
        sandboxId,
      });
      return;
    }

    const span: SpanContext = {
      spanId: randomUUID(),
      requestId: String(req.header("x-request-id") ?? randomUUID()),
      projectId: this.options.project,
      mode,
      sessionId: this.sessionId(req),
      runId: this.runId(req),
      caseId: this.caseId(req),
      extras: {},
    };
    if (sandboxId) span.extras!.sandbox_id = sandboxId;
    if (binding) span.extras!.sandbox_mode = binding.mode;

    res.setHeader("x-alibi-span-id", span.spanId);
    if (sandboxId) res.setHeader("x-alibi-sandbox-id", sandboxId);

    const originalJson = res.json.bind(res);
    let responseBody: unknown;
    res.json = ((body: unknown) => {
      responseBody = body;
      return originalJson(body);
    }) as Response["json"];

    const t0 = performance.now();

    await runWithSandboxAsync(binding ?? null, async () => {
      await runWithSpanAsync(span, async () => {
        if (mode === "verify") {
          try {
            await this.ensureBaselineRestored(span, req.header("x-alibi-baseline-id"));
          } catch (err) {
            console.error("alibi baseline restore failed", err);
            if (req.header("x-alibi-baseline-id")) {
              res.status(409).json({ error: "baseline restore failed" });
              return;
            }
          }
        }

        // Stay inside ALS until after observe so plugin buffers remain visible.
        await withSpan(
          "request",
          {
            attributes: {
              mode,
              path: req.path,
              method: req.method,
              sandbox_id: sandboxId,
            },
            metric: "alibi.request.duration_ms",
          },
          async () => {
            await new Promise<void>((resolve) => {
              const done = () => resolve();
              res.on("finish", done);
              res.on("close", done);
              next();
            });
          },
        );

        try {
          const obs = await this.collectObservations(span);
          if (mode === "record") {
            await this.recordStep(req, span, res.statusCode, responseBody, obs);
            recordRecordLatency(performance.now() - t0, { path: req.path });
          } else if (mode === "verify") {
            await this.verifyStep(req, span, res.statusCode, responseBody, obs);
          }
        } catch (err) {
          console.error("alibi post-request hook failed", err);
        }
      });
    });
  }

  private async collectObservations(span: SpanContext): Promise<ObserveResult> {
    const mutations: ObserveResult["mutations"] = [];
    const reads: ObserveResult["reads"] = [];
    for (const plugin of this.options?.plugins ?? []) {
      const obs = await plugin.observe(span);
      mutations.push(...obs.mutations);
      reads.push(...obs.reads);
    }
    return { mutations, reads };
  }

  private async recordStep(
    req: Request,
    span: SpanContext,
    status: number,
    respBody: unknown,
    obs: ObserveResult,
  ): Promise<void> {
    const client = this.client();
    const sessionId = span.sessionId;
    let headers: Record<string, string> = {};
    for (const key of [
      "content-type",
      "accept",
      "x-alibi-sandbox",
      "x-request-id",
    ]) {
      const v = req.header(key);
      if (v) headers[key] = v;
    }
    let body: unknown = req.body;
    let responseBody = respBody;
    let mutations: unknown = obs.mutations;
    let reads: unknown = obs.reads;
    if (this.options?.redact) {
      headers = redactHeaders(headers);
      body = redactValue(body);
      responseBody = redactValue(responseBody);
      mutations = redactValue(mutations);
      reads = redactValue(reads);
    }
    const step = {
      request: {
        method: req.method,
        path: req.path,
        headers,
        body,
      },
      response: { status, body: responseBody },
      mutations,
      reads,
      assertions: [],
      ignoreRules: [
        { path: "*.created_at", reason: "volatile" },
        { path: "*.createdAt", reason: "volatile" },
        { path: "*.updated_at", reason: "volatile" },
        { path: "*.updatedAt", reason: "volatile" },
        { path: "*.id", reason: "generated id" },
      ],
    };
    if (client && sessionId) {
      await client.uploadStep(sessionId, step);
    }
  }

  private async ensureBaselineRestored(span: SpanContext, requiredId?: string): Promise<void> {
    const runId = span.runId;
    if (!runId) return;
    if (this.baselineRestoredForRun === runId) return;
    const plugins = this.options?.plugins ?? [];
    const client = this.client();
    let snapshotByPlugin: Record<string, unknown> = {};
    if (client && this.options) {
      try {
        const baseline = await client.getActiveBaseline(this.options.project);
        if (requiredId && baseline?.id !== requiredId) throw new Error("active baseline changed");
        if (baseline?.snapshot && typeof baseline.snapshot === "object") {
          snapshotByPlugin = baseline.snapshot as Record<string, unknown>;
        }
      } catch (err) {
        if (requiredId) throw err;
        console.error("alibi failed to load active baseline", err);
      }
    }

    for (const plugin of plugins) {
      const data = snapshotByPlugin[plugin.name];
      if (requiredId && data == null) throw new Error("missing snapshot for " + plugin.name);
      let handle = this.baselineHandles[plugin.name];
      if (data) {
        handle = {
          plugin: plugin.name,
          ref: `cp:${plugin.name}`,
          createdAt: "",
          data: data as Record<string, unknown>,
        };
      }
      if (!handle) {
        handle = await plugin.snapshot(span);
        this.baselineHandles[plugin.name] = handle;
      }
      const t0 = performance.now();
      await withSpan(
        "restore",
        { attributes: { plugin: plugin.name, run_id: runId } },
        async () => {
          await plugin.restore(span, handle!);
        },
      );
      recordRestore(performance.now() - t0, { plugin: plugin.name });
    }
    this.caseCache = null;
    this.baselineRestoredForRun = runId;
    this.verifyStepCounter = 0;
  }

  private async verifyStep(
    req: Request,
    span: SpanContext,
    status: number,
    respBody: unknown,
    obs: ObserveResult,
  ): Promise<void> {
    const client = this.client();
    const caseId = span.caseId;
    const runId = span.runId;

    let expectedStep: Record<string, unknown> | undefined;
    if (client && caseId) {
      if (!this.caseCache || this.caseCache.id !== caseId) {
        const c = await client.getCase(caseId);
        this.caseCache = {
          id: String(c.id),
          steps: (c.steps as Array<Record<string, unknown>>) ?? [],
        };
      }
      const idx = this.verifyStepCounter;
      if (idx < this.caseCache.steps.length) {
        expectedStep = this.caseCache.steps[idx];
      }
      this.verifyStepCounter += 1;
    } else {
      this.verifyStepCounter += 1;
    }

    const diffs: Array<{
      plugin: string;
      target: string;
      message: string;
      expected?: unknown;
      actual?: unknown;
    }> = [];
    let passed = true;

    if (expectedStep) {
      const expStatus = (expectedStep.response as { status?: number } | undefined)
        ?.status;
      if (expStatus != null && expStatus !== status) {
        passed = false;
        diffs.push({
          plugin: "http",
          target: "response.status",
          message: `status expected ${expStatus}, got ${status}`,
          expected: expStatus,
          actual: status,
        });
      }

      const expMutations =
        (expectedStep.mutations as ObserveResult["mutations"]) ?? [];
      const expReads = (expectedStep.reads as ObserveResult["reads"]) ?? [];
      const ignore =
        (expectedStep.ignoreRules as Array<{ path?: string }>) ?? [];

      for (const plugin of this.options?.plugins ?? []) {
        const exp: ObserveResult = {
          mutations: expMutations.filter((m) => m.plugin === plugin.name),
          reads: expReads.filter((r) => r.plugin === plugin.name),
        };
        const act: ObserveResult = {
          mutations: obs.mutations.filter((m) => m.plugin === plugin.name),
          reads: obs.reads.filter((r) => r.plugin === plugin.name),
        };
        const expN = applyIgnores(exp, ignore);
        const actN = applyIgnores(act, ignore);
        const result = await plugin.diff(span, expN, actN);
        if (!result.passed) {
          passed = false;
          for (const entry of result.entries) {
            diffs.push({
              plugin: plugin.name,
              target: entry.target,
              message: entry.message,
              expected: entry.expected,
              actual: entry.actual,
            });
          }
        }
      }
    }

    if (client && runId) {
      await client.reportStepResult(runId, {
        stepId: expectedStep?.id,
        order: expectedStep?.order ?? this.verifyStepCounter,
        passed,
        diffs,
        actual: {
          baselineId: req.header("x-alibi-baseline-id"),
          plugins: (this.options?.plugins ?? []).map(p => p.name),
          request: { method: req.method, path: req.path, body: req.body },
          response: { status, body: respBody },
          mutations: obs.mutations,
          reads: obs.reads,
        },
      });
    }
  }

  async captureBaseline(opts?: {
    label?: string;
  }): Promise<Record<string, SnapshotHandle>> {
    if (!this.options) throw new Error("alibi.init() required");
    const span: SpanContext = {
      spanId: randomUUID(),
      requestId: randomUUID(),
      projectId: this.options.project,
      mode: "record",
    };
    const handles: Record<string, SnapshotHandle> = {};
    const snapshotPayload: Record<string, unknown> = {};
    for (const plugin of this.options.plugins ?? []) {
      const handle = await plugin.snapshot(span);
      handles[plugin.name] = handle;
      this.baselineHandles[plugin.name] = handle;
      snapshotPayload[plugin.name] = handle.data;
    }
    const client = this.client();
    if (client) {
      const storageRefs: Record<string, string> = {};
      for (const [name, h] of Object.entries(handles)) {
        storageRefs[name] = h.ref;
      }
      await client.captureBaseline(this.options.project, {
        label: opts?.label,
        schemaFingerprint: Object.entries(handles)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([n, h]) => `${n}:${h.ref}`)
          .join("+"),
        storageRefs,
        snapshot: snapshotPayload,
      });
    }
    return handles;
  }
}

export const alibi: AlibiHandle = new Alibi();
export default alibi;
