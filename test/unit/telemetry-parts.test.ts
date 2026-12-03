import { afterEach, describe, expect, it, vi } from "vitest";

import { AttributeStore, ATTRIBUTE_LIMITS, encodeAttributes } from "../../src/telemetry/attributes";
import { BreadcrumbBuffer, MAX_BREADCRUMBS } from "../../src/telemetry/breadcrumbs";
import {
  installGlobalErrorHandler,
  installRejectionTracker,
  uninstallGlobalErrorHandler,
  type CapturedError,
  type GlobalErrorHandler,
} from "../../src/telemetry/errorHandler";
import { backoffDelay, ReportQueue, utf8Length } from "../../src/telemetry/queue";
import { createMemoryStorage, createNativeStorage, readJson, StorageKeys } from "../../src/telemetry/storage";
import { FakeNativeCodePush } from "../helpers/fakeNative";

describe("telemetry storage", () => {
  it("uses the native module's files", () => {
    const native = new FakeNativeCodePush({});
    const storage = createNativeStorage(() => native);
    expect(storage.get("attributes")).toBe("");
    expect(storage.set("attributes", '{"a":1}')).toBe(true);
    expect(native.telemetryFiles.attributes).toBe('{"a":1}');
    expect(storage.get("attributes")).toBe('{"a":1}');
    expect(storage.set("attributes", "")).toBe(true);
    expect(native.telemetryFiles.attributes).toBeUndefined();
  });

  it("falls back to memory without the native methods and never throws", () => {
    const storage = createNativeStorage(() => ({}) as any);
    expect(storage.set("k", "v")).toBe(true);
    expect(storage.get("k")).toBe("v");
    const throwing = createNativeStorage(
      () =>
        ({
          getTelemetryValue: () => {
            throw new Error("boom");
          },
          setTelemetryValue: () => {
            throw new Error("boom");
          },
        }) as any,
    );
    expect(throwing.get("k")).toBe("");
    expect(throwing.set("k", "v")).toBe(false);
  });

  it("treats corrupt JSON as missing", () => {
    const storage = createMemoryStorage({ attributes: "{not json" });
    expect(readJson(storage, "attributes", { ok: true })).toEqual({ ok: true });
  });
});

describe("attributes", () => {
  it("persists, merges and removes attributes", () => {
    const native = new FakeNativeCodePush({});
    const storage = createNativeStorage(() => native);
    const store = new AttributeStore(storage);
    expect(store.set({ plan: "pro", city: "Cairo" })).toEqual({ plan: "pro", city: "Cairo" });
    expect(JSON.parse(native.telemetryFiles[StorageKeys.attributes])).toEqual({ plan: "pro", city: "Cairo" });

    // A new instance (next app launch) reads them back.
    const reloaded = new AttributeStore(createNativeStorage(() => native));
    expect(reloaded.get()).toEqual({ plan: "pro", city: "Cairo" });
    expect(reloaded.set({ city: null, beta: true, level: 3 })).toEqual({ plan: "pro", beta: true, level: 3 });
    reloaded.clear();
    expect(native.telemetryFiles[StorageKeys.attributes]).toBeUndefined();
    expect(new AttributeStore(createNativeStorage(() => native)).get()).toEqual({});
  });

  it("skips invalid keys and values without throwing", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const store = new AttributeStore(createMemoryStorage());
    const result = store.set({
      ok: "yes",
      "1bad": "x",
      platform: "ios", // built-in property
      [`k${"x".repeat(40)}`]: "too long key",
      "with space": "x",
      long: "x".repeat(ATTRIBUTE_LIMITS.maxValueLength + 1),
      obj: { a: 1 } as any,
      nan: Number.NaN,
    });
    expect(result).toEqual({ ok: "yes" });
    expect(log).toHaveBeenCalled();
    expect(store.set(null as any)).toEqual({ ok: "yes" });
    log.mockRestore();
  });

  it("caps the number of attributes", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const store = new AttributeStore(createMemoryStorage());
    const many: Record<string, string> = {};
    for (let i = 0; i < ATTRIBUTE_LIMITS.maxAttributes + 5; i++) many[`k${i}`] = "v";
    expect(Object.keys(store.set(many))).toHaveLength(ATTRIBUTE_LIMITS.maxAttributes);
    // Updating an existing key still works at the cap.
    expect(store.set({ k0: "changed" }).k0).toBe("changed");
    log.mockRestore();
  });

  it("keeps the JSON form within 2048 characters", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const store = new AttributeStore(createMemoryStorage());
    for (let i = 0; i < 12; i++) store.set({ [`key${i}`]: "v".repeat(200) });
    const json = JSON.stringify(store.get());
    expect(json.length).toBeLessThanOrEqual(ATTRIBUTE_LIMITS.maxJsonLength);
    expect(Object.keys(store.get()).length).toBe(9); // 9 * ~210 chars fit, the 10th does not
    expect(encodeAttributes(store.get())).toBe(json);
    expect(encodeAttributes({})).toBeUndefined();
    log.mockRestore();
  });

  it("ignores a tampered stored document", () => {
    const store = new AttributeStore(createMemoryStorage({ attributes: JSON.stringify({ good: 1, "bad key": 2, arr: [1] }) }));
    expect(store.get()).toEqual({ good: 1 });
  });
});

describe("breadcrumbs", () => {
  it("is a ring buffer of the newest entries", () => {
    let t = 0;
    const b = new BreadcrumbBuffer(MAX_BREADCRUMBS, () => ++t);
    for (let i = 0; i < MAX_BREADCRUMBS + 5; i++) b.add(`m${i}`);
    const list = b.list();
    expect(list).toHaveLength(MAX_BREADCRUMBS);
    expect(list[0].message).toBe("m5");
    expect(list[list.length - 1].message).toBe(`m${MAX_BREADCRUMBS + 4}`);
  });

  it("truncates to the protocol limits and uses ISO times", () => {
    const b = new BreadcrumbBuffer(MAX_BREADCRUMBS, () => Date.UTC(2026, 11, 2, 9, 0, 0));
    b.add("y".repeat(1000), "x".repeat(100));
    b.add("plain");
    const [crumb, plain] = b.list();
    expect(crumb.category).toHaveLength(50);
    expect(crumb.message).toHaveLength(300);
    expect(crumb.time).toBe("2026-12-02T09:00:00.000Z");
    expect(plain.category).toBe("app");
  });

  it("restores only valid entries", () => {
    const b = new BreadcrumbBuffer(3);
    const t = "2026-12-02T09:00:00.000Z";
    b.restore([{ message: "a", time: t }, null, 5, { message: "x" }, { message: "b", time: t }, { message: "c", time: t }, { message: "d", time: t }]);
    expect(b.list().map((c) => c.message)).toEqual(["b", "c", "d"]);
    b.restore("nope");
    expect(b.list()).toHaveLength(3);
  });
});

describe("report queue", () => {
  function makeQueue(options = {}) {
    let now = 1_000_000;
    const storage = createMemoryStorage();
    const queue = new ReportQueue<{ n: number }>(storage, options, () => now, () => 0.5);
    return { queue, storage, advance: (ms: number) => (now += ms), now: () => now };
  }

  it("persists items and sends them in batches", async () => {
    const { queue, storage } = makeQueue();
    for (let n = 0; n < 5; n++) expect(queue.enqueue({ n })).toBe(true);
    expect(JSON.parse(storage.data[StorageKeys.queue])).toHaveLength(5);
    const batches: number[][] = [];
    const delivered = await queue.flush(async (payloads) => {
      batches.push(payloads.map((p) => p.n));
      return { ok: true };
    }, 2);
    expect(delivered).toBe(5);
    expect(batches).toEqual([[0, 1], [2, 3], [4]]);
    expect(queue.size()).toBe(0);
    expect(storage.data[StorageKeys.queue]).toBeUndefined();
  });

  it("caps the number of items (drops the oldest) and the item size", () => {
    const { queue } = makeQueue({ maxItems: 3, maxItemBytes: 50 });
    for (let n = 0; n < 5; n++) queue.enqueue({ n });
    expect(queue.items().map((i) => i.payload.n)).toEqual([2, 3, 4]);
    expect(queue.enqueue({ n: 1, pad: "x".repeat(100) } as any)).toBe(false);
    expect(queue.size()).toBe(3);
  });

  it("drops the lowest priority items first when full", () => {
    const storage = createMemoryStorage();
    const queue = new ReportQueue<{ n: number; fatal: boolean }>(storage, { maxItems: 3, priority: (p) => ((p as { fatal: boolean }).fatal ? 1 : 0) });
    queue.enqueue({ n: 1, fatal: true });
    queue.enqueue({ n: 2, fatal: false });
    queue.enqueue({ n: 3, fatal: true });
    queue.enqueue({ n: 4, fatal: false }); // drops 2
    queue.enqueue({ n: 5, fatal: true }); // drops 4
    expect(queue.items().map((i) => i.payload.n)).toEqual([1, 3, 5]);
    queue.enqueue({ n: 6, fatal: true }); // all fatal: drops the oldest
    expect(queue.items().map((i) => i.payload.n)).toEqual([3, 5, 6]);
  });

  it("backs off exponentially on retryable failures and stops the flush", async () => {
    const { queue, advance } = makeQueue({ baseBackoffMs: 1000, maxBackoffMs: 10_000 });
    queue.enqueue({ n: 1 });
    queue.enqueue({ n: 2 });
    const send = vi.fn(async () => ({ ok: false as const, retry: true as const }));
    expect(await queue.flush(send, 1)).toBe(0);
    expect(send).toHaveBeenCalledTimes(1); // stops after the first failing batch
    // attempt 1: base 1000 -> 500..1000, random 0.5 -> 750
    expect(queue.items()[0].attempts).toBe(1);
    expect(queue.nextDueIn()).toBe(0); // second item was never tried
    advance(1);
    await queue.flush(send, 10); // both due? only the second (first is waiting 750ms)
    expect(send).toHaveBeenLastCalledWith([{ n: 2 }]);
    advance(750);
    send.mockClear();
    await queue.flush(send, 10);
    expect((send.mock.calls[0] as unknown[])[0]).toContainEqual({ n: 1 });
    expect(queue.items().find((i) => i.payload.n === 1)!.attempts).toBe(2);
  });

  it("backoffDelay doubles and is capped", () => {
    const o = { baseBackoffMs: 1000, maxBackoffMs: 5000 };
    expect(backoffDelay(1, o, () => 1)).toBe(1000);
    expect(backoffDelay(2, o, () => 1)).toBe(2000);
    expect(backoffDelay(3, o, () => 1)).toBe(4000);
    expect(backoffDelay(10, o, () => 1)).toBe(5000);
    expect(backoffDelay(10, o, () => 0)).toBe(2500);
  });

  it("honours Retry-After", async () => {
    const { queue, now } = makeQueue({ baseBackoffMs: 1000 });
    queue.enqueue({ n: 1 });
    await queue.flush(async () => ({ ok: false, retry: true, retryAfterMs: 60_000 }));
    expect(queue.items()[0].nextAttemptAt).toBe(now() + 60_000);
  });

  it("drops items rejected permanently, after maxAttempts, and when too old", async () => {
    const { queue, advance } = makeQueue({ maxAttempts: 2, baseBackoffMs: 10, maxAgeMs: 100_000 });
    queue.enqueue({ n: 1 });
    await queue.flush(async () => ({ ok: false, retry: false }));
    expect(queue.size()).toBe(0);

    queue.enqueue({ n: 2 });
    const fail = async () => ({ ok: false as const, retry: true as const });
    await queue.flush(fail);
    advance(1000);
    await queue.flush(fail);
    expect(queue.size()).toBe(0);

    queue.enqueue({ n: 3 });
    advance(100_001);
    expect(queue.due()).toHaveLength(0);
  });

  it("treats a throwing sender as retryable and ignores concurrent flushes", async () => {
    const { queue } = makeQueue();
    queue.enqueue({ n: 1 });
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const first = queue.flush(async () => {
      await slow;
      throw new Error("network");
    });
    expect(await queue.flush(async () => ({ ok: true }))).toBe(0);
    release();
    expect(await first).toBe(0);
    expect(queue.items()[0].attempts).toBe(1);
  });

  it("utf8Length counts bytes", () => {
    expect(utf8Length("abc")).toBe(3);
    expect(utf8Length("é")).toBe(2);
    expect(utf8Length("القاهرة")).toBe(14);
    expect(utf8Length("😀")).toBe(4);
  });
});

describe("global error handler", () => {
  afterEach(() => {
    uninstallGlobalErrorHandler(fakeErrorUtils);
    current = undefined;
  });

  let current: GlobalErrorHandler | undefined;
  const fakeErrorUtils = {
    getGlobalHandler: () => current,
    setGlobalHandler: (h: GlobalErrorHandler) => {
      current = h;
    },
  };

  it("captures and then calls the previous handler with the same arguments", () => {
    const previous = vi.fn();
    current = previous;
    const captured: CapturedError[] = [];
    expect(installGlobalErrorHandler((e) => captured.push(e), fakeErrorUtils)).toBe(true);
    const error = new TypeError("undefined is not a function");
    current!(error, true);
    expect(previous).toHaveBeenCalledWith(error, true);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ name: "TypeError", message: "undefined is not a function", isFatal: true, mechanism: "error" });
    expect(captured[0].stack).toContain("TypeError");
  });

  it("still calls the previous handler when capture throws", () => {
    const previous = vi.fn();
    current = previous;
    installGlobalErrorHandler(() => {
      throw new Error("reporter bug");
    }, fakeErrorUtils);
    expect(() => current!(new Error("app"), false)).not.toThrow();
    expect(previous).toHaveBeenCalledTimes(1);
  });

  it("installs only once per runtime (no double chaining)", () => {
    const previous = vi.fn();
    current = previous;
    const a = vi.fn();
    const b = vi.fn();
    installGlobalErrorHandler(a, fakeErrorUtils);
    const handler = current;
    installGlobalErrorHandler(b, fakeErrorUtils);
    expect(current).toBe(handler);
    current!("string error", false);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledWith(expect.objectContaining({ name: "NonError", message: "string error" }));
    expect(previous).toHaveBeenCalledTimes(1);
  });

  it("works without a previous handler and without ErrorUtils", () => {
    const captured: CapturedError[] = [];
    installGlobalErrorHandler((e) => captured.push(e), fakeErrorUtils);
    current!({ message: "plain object", name: "Custom" }, false);
    expect(captured[0]).toMatchObject({ name: "Custom", message: "plain object" });
    uninstallGlobalErrorHandler(fakeErrorUtils);
    expect(installGlobalErrorHandler(() => {}, undefined)).toBe(false);
  });

  it("tracks unhandled rejections through Hermes", () => {
    let options: any;
    const host = { enablePromiseRejectionTracker: (o: any) => (options = o) };
    const captured: CapturedError[] = [];
    expect(installRejectionTracker((e) => captured.push(e), host)).toBe(true);
    expect(options.allRejections).toBe(true);
    options.onUnhandled(1, new Error("nope"));
    expect(captured[0]).toMatchObject({ message: "nope", isFatal: false, mechanism: "unhandled_rejection" });
    expect(installRejectionTracker(() => {}, {})).toBe(false);
  });
});
