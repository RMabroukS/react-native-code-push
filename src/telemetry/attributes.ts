/**
 * Custom segment attributes (codePush.setAttributes). Persisted on the device and sent with every
 * update check so that the server can target a release at a segment.
 */
import log from "../logging";
import { readJson, StorageKeys, writeJson, type TelemetryStorage } from "./storage";

export type AttributeValue = string | number | boolean;
export type Attributes = Record<string, AttributeValue>;

/** Limits of SDK protocol v1 (update check parameter `attrs`). */
export const ATTRIBUTE_LIMITS = {
  maxAttributes: 20,
  keyPattern: /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/,
  maxValueLength: 200,
  /** Length of the JSON text (before URL encoding); the server ignores a longer `attrs`. */
  maxJsonLength: 2048,
};

/** Built-in segment properties: not allowed as custom attribute names. */
export const RESERVED_ATTRIBUTE_KEYS = [
  "appVersion",
  "label",
  "platform",
  "deviceModel",
  "country",
  "locale",
  "clientUniqueId",
  "osVersion",
  "sdkVersion",
  "bucket",
];

export class AttributeStore {
  private cache?: Attributes;

  constructor(private readonly storage: TelemetryStorage) {}

  get(): Attributes {
    if (!this.cache) {
      const stored = readJson<unknown>(this.storage, StorageKeys.attributes, {});
      this.cache = validateAll(stored, /* quiet */ true);
    }
    return { ...this.cache };
  }

  /**
   * Merges `attributes` into the stored set. A `null`/`undefined` value removes that key. Invalid
   * keys/values are skipped with a log message (never thrown). Returns the resulting set.
   */
  set(attributes: Record<string, AttributeValue | null | undefined>): Attributes {
    const next = this.get();
    if (!attributes || typeof attributes !== "object") {
      log("setAttributes expects an object.");
      return next;
    }
    for (const [key, value] of Object.entries(attributes)) {
      if (value === null || value === undefined) {
        delete next[key];
        continue;
      }
      const normalized = normalize(key, value);
      if (normalized === undefined) continue;
      if (!(key in next) && Object.keys(next).length >= ATTRIBUTE_LIMITS.maxAttributes) {
        log(`setAttributes: more than ${ATTRIBUTE_LIMITS.maxAttributes} attributes; "${key}" ignored.`);
        continue;
      }
      const previous = next[key];
      next[key] = normalized;
      if (JSON.stringify(next).length > ATTRIBUTE_LIMITS.maxJsonLength) {
        if (previous === undefined) delete next[key];
        else next[key] = previous;
        log(`setAttributes: the attributes would exceed ${ATTRIBUTE_LIMITS.maxJsonLength} characters as JSON; "${key}" ignored.`);
      }
    }
    this.cache = next;
    writeJson(this.storage, StorageKeys.attributes, Object.keys(next).length ? next : null);
    return { ...next };
  }

  clear(): void {
    this.cache = {};
    writeJson(this.storage, StorageKeys.attributes, null);
  }
}

function normalize(key: string, value: unknown, quiet = false): AttributeValue | undefined {
  if (!ATTRIBUTE_LIMITS.keyPattern.test(key)) {
    if (!quiet) log(`setAttributes: invalid key "${key}" (letters, digits, _ . -; 1-40 characters, starting with a letter).`);
    return undefined;
  }
  if (RESERVED_ATTRIBUTE_KEYS.includes(key)) {
    if (!quiet) log(`setAttributes: "${key}" is a built-in property and cannot be set.`);
    return undefined;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      if (!quiet) log(`setAttributes: "${key}" must be a finite number.`);
      return undefined;
    }
    return value;
  }
  if (typeof value === "string") {
    if (value.length > ATTRIBUTE_LIMITS.maxValueLength) {
      if (!quiet) log(`setAttributes: "${key}" is longer than ${ATTRIBUTE_LIMITS.maxValueLength} characters; ignored.`);
      return undefined;
    }
    return value;
  }
  if (!quiet) log(`setAttributes: "${key}" must be a string, number or boolean.`);
  return undefined;
}

function validateAll(stored: unknown, quiet: boolean): Attributes {
  const out: Attributes = {};
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return out;
  for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
    if (Object.keys(out).length >= ATTRIBUTE_LIMITS.maxAttributes) break;
    const v = normalize(key, value, quiet);
    if (v === undefined) continue;
    out[key] = v;
    if (JSON.stringify(out).length > ATTRIBUTE_LIMITS.maxJsonLength) delete out[key];
  }
  return out;
}

/** The `attrs` update-check parameter (JSON text), or undefined when there are no attributes. */
export function encodeAttributes(attributes: Attributes): string | undefined {
  const keys = Object.keys(attributes);
  if (!keys.length) return undefined;
  const json = JSON.stringify(attributes);
  return json.length <= ATTRIBUTE_LIMITS.maxJsonLength ? json : undefined;
}
