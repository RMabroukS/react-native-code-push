/** A small ring buffer of recent events, attached to crash reports. */

export interface Breadcrumb {
  /** Epoch milliseconds. */
  timestamp: number;
  /** "codepush" for SDK events, "app" for codePush.addBreadcrumb() (or the category passed to it). */
  category: string;
  message: string;
  /** Optional flat data (string/number/boolean values). */
  data?: Record<string, string | number | boolean>;
}

export const MAX_BREADCRUMBS = 30;
export const MAX_BREADCRUMB_MESSAGE = 200;
const MAX_BREADCRUMB_DATA_KEYS = 10;
const MAX_CATEGORY = 32;

export class BreadcrumbBuffer {
  private items: Breadcrumb[] = [];
  private listener?: () => void;

  constructor(
    private readonly capacity = MAX_BREADCRUMBS,
    private readonly now: () => number = Date.now,
  ) {}

  /** Called after every add (used to persist the buffer with the session marker). */
  onChange(listener: () => void): void {
    this.listener = listener;
  }

  add(category: string, message: string, data?: Record<string, unknown>): void {
    try {
      const crumb: Breadcrumb = {
        timestamp: this.now(),
        category: truncate(String(category || "app"), MAX_CATEGORY),
        message: truncate(String(message ?? ""), MAX_BREADCRUMB_MESSAGE),
      };
      const cleanData = sanitizeData(data);
      if (cleanData) crumb.data = cleanData;
      this.items.push(crumb);
      if (this.items.length > this.capacity) {
        this.items.splice(0, this.items.length - this.capacity);
      }
      this.listener?.();
    } catch {
      // never throw from a breadcrumb
    }
  }

  list(): Breadcrumb[] {
    return this.items.slice();
  }

  /** Restores a persisted buffer (keeps the newest `capacity` valid entries). */
  restore(items: unknown): void {
    if (!Array.isArray(items)) return;
    this.items = items
      .filter((b): b is Breadcrumb => !!b && typeof b === "object" && typeof (b as Breadcrumb).message === "string")
      .slice(-this.capacity);
  }

  clear(): void {
    this.items = [];
  }
}

export function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function sanitizeData(data?: Record<string, unknown>): Record<string, string | number | boolean> | undefined {
  if (!data || typeof data !== "object") return undefined;
  const out: Record<string, string | number | boolean> = {};
  let n = 0;
  for (const [k, v] of Object.entries(data)) {
    if (n >= MAX_BREADCRUMB_DATA_KEYS) break;
    if (typeof v === "string") out[truncate(k, 32)] = truncate(v, 100);
    else if ((typeof v === "number" && Number.isFinite(v)) || typeof v === "boolean") out[truncate(k, 32)] = v;
    else continue;
    n++;
  }
  return n > 0 ? out : undefined;
}
