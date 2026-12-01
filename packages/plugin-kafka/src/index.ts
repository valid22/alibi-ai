/**
 * Kafka plugin — topic/prefix isolation + produce/consume observation.
 * In-memory topic log by default (no broker required for tests/demos).
 */

import type {
  AlibiPlugin,
  ObserveResult,
  SnapshotHandle,
  SpanContext,
} from "@alibi/plugin-contract";
import {
  BasePlugin,
  connectionPinKey,
  emptyObserve,
  getBuffer,
  getSandboxBinding,
} from "@alibi/plugin-contract";

export interface KafkaMessage {
  offset: number;
  key?: unknown;
  value: unknown;
  headers: Record<string, string>;
}

export class InMemoryKafka {
  topics = new Map<string, KafkaMessage[]>();

  produce(
    topic: string,
    value: unknown,
    opts?: { key?: unknown; headers?: Record<string, string> },
  ): KafkaMessage {
    const log = this.topics.get(topic) ?? [];
    const entry: KafkaMessage = {
      offset: log.length,
      key: opts?.key,
      value: structuredClone(value),
      headers: { ...(opts?.headers ?? {}) },
    };
    log.push(entry);
    this.topics.set(topic, log);
    return entry;
  }

  consume(
    topic: string,
    opts?: { fromOffset?: number; maxMessages?: number },
  ): KafkaMessage[] {
    const log = this.topics.get(topic) ?? [];
    let batch = log.slice(opts?.fromOffset ?? 0);
    if (opts?.maxMessages != null) batch = batch.slice(0, opts.maxMessages);
    return structuredClone(batch);
  }

  snapshotTopics(prefix: string): Record<string, KafkaMessage[]> {
    const out: Record<string, KafkaMessage[]> = {};
    for (const [topic, messages] of this.topics) {
      if (!topic.startsWith(prefix)) continue;
      const short = topic.startsWith(prefix) ? topic.slice(prefix.length) : topic;
      out[short] = structuredClone(messages);
    }
    return out;
  }

  restoreTopics(prefix: string, topics: Record<string, KafkaMessage[]>): void {
    for (const topic of [...this.topics.keys()]) {
      if (topic.startsWith(prefix)) this.topics.delete(topic);
    }
    for (const [short, messages] of Object.entries(topics ?? {})) {
      const full = short.startsWith(prefix) ? short : `${prefix}${short}`;
      this.topics.set(
        full,
        (messages ?? []).map((msg, i) => ({
          offset: i,
          key: msg.key,
          value: structuredClone(msg.value),
          headers: { ...(msg.headers ?? {}) },
        })),
      );
    }
  }
}

const defaultStore = new InMemoryKafka();

export interface KafkaPluginOptions {
  bootstrapServers?: string;
  topicPrefix?: string;
  store?: InMemoryKafka;
}

export class KafkaPlugin extends BasePlugin implements AlibiPlugin {
  override name = "kafka";
  bootstrapServers?: string;
  topicPrefix: string;
  private store: InMemoryKafka;

  constructor(options: KafkaPluginOptions = {}) {
    super();
    this.bootstrapServers = options.bootstrapServers;
    this.topicPrefix = options.topicPrefix ?? "alibi.";
    this.store = options.store ?? defaultStore;
  }

  activePrefix(): string {
    const binding = getSandboxBinding();
    const extras = (binding?.extras ?? {}) as Record<string, unknown>;
    const prefix = extras.kafka_prefix ?? extras.kafkaPrefix;
    if (typeof prefix === "string" && prefix) return prefix;
    return this.topicPrefix;
  }

  topic(name: string): string {
    const prefix = this.activePrefix();
    return name.startsWith(prefix) ? name : `${prefix}${name}`;
  }

  async produce(
    topic: string,
    value: unknown,
    opts?: { key?: unknown; headers?: Record<string, string> },
  ): Promise<KafkaMessage> {
    const full = this.topic(topic);
    const entry = this.store.produce(full, value, opts);
    const buf = getBuffer();
    buf?.addMutation({
      plugin: this.name,
      op: "PRODUCE",
      target: topic,
      before: undefined,
      after: {
        offset: entry.offset,
        key: opts?.key,
        value,
        headers: opts?.headers ?? {},
      },
    });
    return entry;
  }

  async consume(
    topic: string,
    opts?: { fromOffset?: number; maxMessages?: number },
  ): Promise<KafkaMessage[]> {
    const messages = this.store.consume(this.topic(topic), opts);
    const buf = getBuffer();
    buf?.addRead({
      plugin: this.name,
      op: "CONSUME",
      target: topic,
      result: messages,
    });
    return messages;
  }

  override async snapshot(_ctx: SpanContext): Promise<SnapshotHandle> {
    const prefix = this.activePrefix();
    return {
      plugin: this.name,
      ref: `kafka://${prefix}`,
      createdAt: new Date().toISOString(),
      data: {
        topics: this.store.snapshotTopics(prefix),
        prefix,
        bootstrap: this.bootstrapServers,
      },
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
    const topics =
      ((handle.data?.topics as Record<string, KafkaMessage[]>) ?? {}) || {};
    this.store.restoreTopics(prefix, topics);
  }
}

export function createKafkaPlugin(options?: KafkaPluginOptions): KafkaPlugin {
  return new KafkaPlugin(options);
}

/** @internal pin helper for future real clients */
export function kafkaPinKey(): string {
  return connectionPinKey(getSandboxBinding(), "kafka");
}
