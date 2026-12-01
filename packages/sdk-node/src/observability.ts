/**
 * Structured spans + metrics for the Alibi SDK (record latency, restore, pool wait).
 */

import { redactValue } from "./redaction.js";

export interface MetricSample {
  name: string;
  value: number;
  unit: string;
  labels: Record<string, string>;
}

export class MetricsRegistry {
  samples: MetricSample[] = [];
  counters: Record<string, number> = {};

  observe(
    name: string,
    value: number,
    opts?: { unit?: string; labels?: Record<string, string> },
  ): void {
    this.samples.push({
      name,
      value,
      unit: opts?.unit ?? "ms",
      labels: opts?.labels ?? {},
    });
  }

  incr(name: string, amount = 1): void {
    this.counters[name] = (this.counters[name] ?? 0) + amount;
  }

  snapshot(): {
    samples: MetricSample[];
    counters: Record<string, number>;
  } {
    return {
      samples: this.samples.slice(-200),
      counters: { ...this.counters },
    };
  }

  reset(): void {
    this.samples = [];
    this.counters = {};
  }
}

export const metrics = new MetricsRegistry();

export interface AlibiSpan {
  name: string;
  attributes: Record<string, unknown>;
  startNs: number;
  endNs: number;
  status: string;
  error?: string;
  durationMs: number;
}

export async function withSpan<T>(
  name: string,
  opts: {
    attributes?: Record<string, unknown>;
    metric?: string;
  },
  fn: (span: AlibiSpan) => Promise<T> | T,
): Promise<T> {
  const span: AlibiSpan = {
    name,
    attributes: { ...(opts.attributes ?? {}) },
    startNs: process.hrtime.bigint() as unknown as number,
    endNs: 0,
    status: "ok",
    durationMs: 0,
  };
  const start = process.hrtime.bigint();
  try {
    return await fn(span);
  } catch (err) {
    span.status = "error";
    span.error = err instanceof Error ? err.message : String(err);
    metrics.incr(`${name}.errors`);
    throw err;
  } finally {
    const end = process.hrtime.bigint();
    span.endNs = Number(end);
    span.durationMs = Number(end - start) / 1_000_000;
    metrics.incr(`${name}.count`);
    const metricName = opts.metric ?? `alibi.${name}.duration_ms`;
    metrics.observe(metricName, span.durationMs, {
      labels: { status: span.status },
    });
    // Structured log without dumping secrets
    console.info(
      JSON.stringify({
        msg: "alibi.span",
        name: span.name,
        attributes: redactValue(span.attributes),
        duration_ms: span.durationMs,
        status: span.status,
        error: span.error,
      }),
    );
  }
}

export function recordPoolWait(
  ms: number,
  opts?: { sandboxId?: string },
): void {
  metrics.observe("alibi.pool.wait_ms", ms, {
    labels: opts?.sandboxId ? { sandbox_id: opts.sandboxId } : {},
  });
}

export function recordRestore(ms: number, opts: { plugin: string }): void {
  metrics.observe("alibi.restore.duration_ms", ms, {
    labels: { plugin: opts.plugin },
  });
}

export function recordRecordLatency(
  ms: number,
  opts: { path: string },
): void {
  metrics.observe("alibi.record.latency_ms", ms, {
    labels: { path: opts.path },
  });
}
