/**
 * A small ring buffer of recent events, attached to error reports (SDK protocol v1: at most 20
 * entries of { time, category (<= 50 chars), message (<= 300 chars) }).
 */

export interface Breadcrumb {
  /** ISO 8601 time. */
  time: string;
  /** "codepush" for SDK events, "app" (default) or the category passed to codePush.addBreadcrumb(). */
  category: string;
  message: string;
}

export const MAX_BREADCRUMBS = 20;
export const MAX_BREADCRUMB_MESSAGE = 300;
export const MAX_BREADCRUMB_CATEGORY = 50;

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

  add(message: string, category = "app"): void {
    try {
      this.items.push({
        time: new Date(this.now()).toISOString(),
        category: truncate(String(category || "app"), MAX_BREADCRUMB_CATEGORY),
        message: truncate(String(message ?? ""), MAX_BREADCRUMB_MESSAGE),
      });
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
      .filter(
        (b): b is Breadcrumb =>
          !!b && typeof b === "object" && typeof (b as Breadcrumb).message === "string" && typeof (b as Breadcrumb).time === "string",
      )
      .map((b) => ({ time: b.time, category: String(b.category ?? "app"), message: b.message }))
      .slice(-this.capacity);
  }

  clear(): void {
    this.items = [];
  }
}

export function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}
