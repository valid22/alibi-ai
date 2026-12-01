/**
 * Generic queue plugin (SQS / Rabbit / Redis-list style).
 * In-memory FIFO by default.
 */

import type {
  AlibiPlugin,
  ObserveResult,
  SnapshotHandle,
  SpanContext,
} from "@alibi/plugin-contract";
import {
  BasePlugin,
  emptyObserve,
  getBuffer,
  getSandboxBinding,
} from "@alibi/plugin-contract";

export class InMemoryQueueStore {
  queues = new Map<string, unknown[]>();

  enqueue(name: string, message: unknown): number {
    const q = this.queues.get(name) ?? [];
    q.push(structuredClone(message));
    this.queues.set(name, q);
    return q.length - 1;
  }

  dequeue(name: string): unknown {
    const q = this.queues.get(name) ?? [];
    if (!q.length) return null;
    const msg = q.shift();
    this.queues.set(name, q);
    return msg;
  }

  peek(name: string, limit = 10): unknown[] {
    return structuredClone((this.queues.get(name) ?? []).slice(0, limit));
  }

  depth(name: string): number {
    return (this.queues.get(name) ?? []).length;
  }

  snapshotPrefix(prefix: string): Record<string, unknown[]> {
    const out: Record<string, unknown[]> = {};
    for (const [name, messages] of this.queues) {
      if (!name.startsWith(prefix)) continue;
      const short = name.startsWith(prefix) ? name.slice(prefix.length) : name;
      out[short] = structuredClone(messages);
    }
    return out;
  }

  restorePrefix(prefix: string, queues: Record<string, unknown[]>): void {
    for (const name of [...this.queues.keys()]) {
      if (name.startsWith(prefix)) this.queues.delete(name);
    }
    for (const [short, messages] of Object.entries(queues ?? {})) {
      const full = short.startsWith(prefix) ? short : `${prefix}${short}`;
      this.queues.set(full, structuredClone(messages ?? []));
    }
  }
}

const defaultStore = new InMemoryQueueStore();

export interface QueuePluginOptions {
  queueName?: string;
  prefix?: string;
  store?: InMemoryQueueStore;
}

export class QueuePlugin extends BasePlugin implements AlibiPlugin {
  override name = "queue";
  queueName: string;
  prefix: string;
  private store: InMemoryQueueStore;

  constructor(options: QueuePluginOptions = {}) {
    super();
    this.queueName = options.queueName ?? "default";
    this.prefix = options.prefix ?? "alibi:";
    this.store = options.store ?? defaultStore;
  }

  activePrefix(): string {
    const binding = getSandboxBinding();
    const extras = (binding?.extras ?? {}) as Record<string, unknown>;
    const prefix = extras.queue_prefix ?? extras.queuePrefix;
    if (typeof prefix === "string" && prefix) return prefix;
    return this.prefix;
  }

  nameFor(queueName?: string): string {
    const short = queueName ?? this.queueName;
    const prefix = this.activePrefix();
    return short.startsWith(prefix) ? short : `${prefix}${short}`;
  }

  async enqueue(message: unknown, queueName?: string): Promise<number> {
    const full = this.nameFor(queueName);
    const idx = this.store.enqueue(full, message);
    getBuffer()?.addMutation({
      plugin: this.name,
      op: "ENQUEUE",
      target: queueName ?? this.queueName,
      before: undefined,
      after: { index: idx, message },
    });
    return idx;
  }

  async dequeue(queueName?: string): Promise<unknown> {
    const full = this.nameFor(queueName);
    const beforeDepth = this.store.depth(full);
    const message = this.store.dequeue(full);
    getBuffer()?.addMutation({
      plugin: this.name,
      op: "DEQUEUE",
      target: queueName ?? this.queueName,
      before: { depth: beforeDepth },
      after: { message },
    });
    return message;
  }

  async peek(opts?: { queueName?: string; limit?: number }): Promise<unknown[]> {
    const messages = this.store.peek(
      this.nameFor(opts?.queueName),
      opts?.limit ?? 10,
    );
    getBuffer()?.addRead({
      plugin: this.name,
      op: "PEEK",
      target: opts?.queueName ?? this.queueName,
      result: messages,
    });
    return messages;
  }

  async depth(queueName?: string): Promise<number> {
    const n = this.store.depth(this.nameFor(queueName));
    getBuffer()?.addRead({
      plugin: this.name,
      op: "DEPTH",
      target: queueName ?? this.queueName,
      result: n,
    });
    return n;
  }

  override async snapshot(_ctx: SpanContext): Promise<SnapshotHandle> {
    const prefix = this.activePrefix();
    return {
      plugin: this.name,
      ref: `queue://${prefix}`,
      createdAt: new Date().toISOString(),
      data: { queues: this.store.snapshotPrefix(prefix), prefix },
    };
  }

  override async observe(_ctx: SpanContext): Promise<ObserveResult> {
    const buf = getBuffer();
    if (!buf) return emptyObserve();
    return {
      mutations: buf.mutations.filter((m) => m.plugin === this.name),
      reads: buf.reads.filter((r) => r.plugin === this.name),
    };
  }

  override async restore(
    _ctx: SpanContext,
    handle: SnapshotHandle,
  ): Promise<void> {
    const prefix = this.activePrefix();
    const queues =
      ((handle.data?.queues as Record<string, unknown[]>) ?? {}) || {};
    this.store.restorePrefix(prefix, queues);
  }
}

export function createQueuePlugin(options?: QueuePluginOptions): QueuePlugin {
  return new QueuePlugin(options);
}
