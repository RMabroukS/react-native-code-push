/**
 * Persistent report queue with caps and exponential backoff.
 *
 * Items are written to disk (the native telemetry store) as soon as they are enqueued, so a report
 * survives the crash that produced it. `flush` sends what is due; a failed send keeps the item and
 * schedules the next attempt with exponential backoff (and full jitter), honouring a server
 * Retry-After. Permanently rejected items (4xx other than 408/429) are dropped.
 */
import { readJson, StorageKeys, writeJson, type TelemetryStorage } from "./storage";

export interface QueuedItem<T = unknown> {
  id: string;
  /** Epoch ms when the item was created. */
  createdAt: number;
  attempts: number;
  /** Epoch ms before which the item is not sent again. */
  nextAttemptAt: number;
  payload: T;
}

export interface QueueOptions {
  /** Maximum number of items kept (the oldest are dropped first). */
  maxItems: number;
  /** Maximum JSON size of one payload in bytes (larger ones are rejected by enqueue). */
  maxItemBytes: number;
  /** Items older than this are dropped (ms). */
  maxAgeMs: number;
  /** Items are dropped after this many failed attempts. */
  maxAttempts: number;
  /** First retry delay (ms); doubles per attempt. */
  baseBackoffMs: number;
  /** Upper bound of the retry delay (ms). */
  maxBackoffMs: number;
  /**
   * Priority of an item when the queue is full: items with the lowest priority are dropped first
   * (oldest first among equals). Default: all equal (drop the oldest).
   */
  priority?: (payload: unknown) => number;
}

export const DEFAULT_QUEUE_OPTIONS: QueueOptions = {
  maxItems: 30,
  maxItemBytes: 16 * 1024,
  maxAgeMs: 7 * 24 * 3600 * 1000,
  maxAttempts: 8,
  baseBackoffMs: 30 * 1000,
  maxBackoffMs: 6 * 3600 * 1000,
};

/** Result of sending a batch. */
export type SendOutcome =
  | { ok: true }
  /** Keep the items and retry later (network error, 5xx, 408, 429). */
  | { ok: false; retry: true; retryAfterMs?: number }
  /** Drop the items (the server rejected them permanently). */
  | { ok: false; retry: false };

export type BatchSender<T> = (payloads: T[]) => Promise<SendOutcome>;

export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

export function backoffDelay(attempts: number, options: Pick<QueueOptions, "baseBackoffMs" | "maxBackoffMs">, random = Math.random): number {
  const exp = Math.min(options.maxBackoffMs, options.baseBackoffMs * Math.pow(2, Math.max(0, attempts - 1)));
  // "Equal jitter": between half and the full delay, so retries spread out but never hammer.
  return Math.round(exp / 2 + (random() * exp) / 2);
}

export class ReportQueue<T = unknown> {
  readonly options: QueueOptions;
  private sending = false;
  private seq = 0;

  constructor(
    private readonly storage: TelemetryStorage,
    options: Partial<QueueOptions> = {},
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
    private readonly key: string = StorageKeys.queue,
  ) {
    this.options = { ...DEFAULT_QUEUE_OPTIONS, ...options };
  }

  items(): QueuedItem<T>[] {
    const raw = readJson<unknown>(this.storage, this.key, []);
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (i): i is QueuedItem<T> =>
        !!i && typeof i === "object" && typeof (i as QueuedItem).id === "string" && typeof (i as QueuedItem).createdAt === "number",
    );
  }

  size(): number {
    return this.items().length;
  }

  /** Adds an item. Returns false if it is too large or could not be stored. */
  enqueue(payload: T): boolean {
    try {
      const json = JSON.stringify(payload);
      if (utf8Length(json) > this.options.maxItemBytes) return false;
      const now = this.now();
      const items = this.prune(this.items(), now);
      items.push({ id: `${now.toString(36)}-${(this.seq++).toString(36)}-${Math.floor(this.random() * 1e9).toString(36)}`, createdAt: now, attempts: 0, nextAttemptAt: 0, payload });
      while (items.length > this.options.maxItems) this.evictOne(items);
      return writeJson(this.storage, this.key, items);
    } catch {
      return false;
    }
  }

  /** Items whose next attempt is due. */
  due(): QueuedItem<T>[] {
    const now = this.now();
    return this.prune(this.items(), now).filter((i) => i.nextAttemptAt <= now);
  }

  /**
   * Sends the due items in batches of `batchSize` with `send`. Returns the number of items
   * delivered. Never throws; concurrent calls return 0.
   */
  async flush(send: BatchSender<T>, batchSize = 10): Promise<number> {
    if (this.sending) return 0;
    this.sending = true;
    let delivered = 0;
    try {
      const due = this.due();
      for (let i = 0; i < due.length; i += batchSize) {
        const batch = due.slice(i, i + batchSize);
        let outcome: SendOutcome;
        try {
          outcome = await send(batch.map((b) => b.payload));
        } catch {
          outcome = { ok: false, retry: true };
        }
        const ids = new Set(batch.map((b) => b.id));
        if (outcome.ok || !outcome.retry) {
          this.ack(ids);
          if (outcome.ok) delivered += batch.length;
          continue;
        }
        this.retry(ids, outcome.retryAfterMs);
        break; // the server or network is unhappy: stop for now.
      }
    } catch {
      // never throw
    } finally {
      this.sending = false;
    }
    return delivered;
  }

  /** Delay until the next item is due (ms), or null when the queue is empty. */
  nextDueIn(): number | null {
    const items = this.items();
    if (!items.length) return null;
    const next = Math.min(...items.map((i) => i.nextAttemptAt));
    return Math.max(0, next - this.now());
  }

  clear(): void {
    writeJson(this.storage, this.key, null);
  }

  /** Removes delivered (or permanently rejected) items. */
  ack(ids: Set<string>): void {
    const rest = this.items().filter((i) => !ids.has(i.id));
    writeJson(this.storage, this.key, rest.length ? rest : null);
  }

  /** Counts a failed attempt for these items and schedules their next attempt (backoff / Retry-After). */
  retry(ids: Set<string>, retryAfterMs?: number): void {
    const now = this.now();
    const items = this.items()
      .map((i) => {
        if (!ids.has(i.id)) return i;
        const attempts = i.attempts + 1;
        const delay = Math.max(backoffDelay(attempts, this.options, this.random), retryAfterMs ?? 0);
        return { ...i, attempts, nextAttemptAt: now + Math.min(delay, Math.max(this.options.maxBackoffMs, retryAfterMs ?? 0)) };
      })
      .filter((i) => i.attempts < this.options.maxAttempts);
    writeJson(this.storage, this.key, items.length ? items : null);
  }

  private evictOne(items: QueuedItem<T>[]): void {
    const priority = this.options.priority;
    if (!priority) {
      items.shift();
      return;
    }
    let victim = 0;
    let lowest = Infinity;
    items.forEach((item, index) => {
      const p = priority(item.payload);
      if (p < lowest) {
        lowest = p;
        victim = index;
      }
    });
    items.splice(victim, 1);
  }

  private prune(items: QueuedItem<T>[], now: number): QueuedItem<T>[] {
    return items.filter((i) => now - i.createdAt <= this.options.maxAgeMs && i.attempts < this.options.maxAttempts);
  }
}
