import { createCodec } from "../../codec/core/codec.ts";
import { INVALID, type Invalid, type IssueCollector } from "../../codec/core/collector.ts";
import { builtinIssues, reportIssue } from "../../codec/core/issues.ts";
import type { Codec } from "../../codec/core/namespace.ts";
import { isPlainObject, writeOwnField } from "../../shared/object.ts";

/** 纯 JSON 标量、数组或键值树（仅含有限数值且 -0 归一为 0，不含 undefined / NaN / ±Infinity / 非纯对象） */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

function normalizeParsedJson(value: unknown): JsonValue {
  if (typeof value === "number") {
    return value === 0 ? 0 : value;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const prev = value[i];
      const next = normalizeParsedJson(prev);
      if (!Object.is(next, prev)) value[i] = next;
    }
    return value as JsonValue;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const prev = record[key];
      const next = normalizeParsedJson(prev);
      if (!Object.is(next, prev)) writeOwnField(record, key, next);
    }
    return record as JsonValue;
  }
  return value as JsonValue;
}

function isPlainJsonArray(value: unknown): value is unknown[] {
  return (
    Array.isArray(value) &&
    Object.getPrototypeOf(value) === Array.prototype &&
    !Object.hasOwn(value, "toJSON")
  );
}

function hasCustomToJson(value: object): boolean {
  return (
    Object.hasOwn(value, "toJSON") && typeof (value as { toJSON?: unknown }).toJSON === "function"
  );
}

function sanitizeJsonForEncode(
  value: unknown,
  collector: IssueCollector,
  ancestors?: Set<object>,
): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? value === 0
        ? 0
        : value
      : reportIssue(collector, builtinIssues.jsonUnserializable());
  }
  if (typeof value !== "object") {
    return reportIssue(collector, builtinIssues.jsonUnserializable());
  }
  if (ancestors?.has(value)) {
    return reportIssue(collector, builtinIssues.jsonUnserializable());
  }
  if (isPlainJsonArray(value)) {
    const activeAncestors = ancestors ?? new Set<object>();
    activeAncestors.add(value);
    try {
      const out: unknown[] = [];
      let failed = false;
      for (let index = 0; index < value.length; index++) {
        if (!(index in value)) {
          collector.pushSegment(index);
          reportIssue(collector, builtinIssues.jsonUnserializable());
          collector.popSegment();
          failed = true;
          continue;
        }
        collector.pushSegment(index);
        let item: unknown;
        try {
          item = sanitizeJsonForEncode(value[index], collector, activeAncestors);
        } finally {
          collector.popSegment();
        }
        if (item === INVALID) failed = true;
        else if (!failed) out.push(item);
      }
      return failed ? INVALID : out;
    } finally {
      activeAncestors.delete(value);
    }
  }
  if (!isPlainObject(value) || hasCustomToJson(value)) {
    return reportIssue(collector, builtinIssues.jsonUnserializable());
  }
  const activeAncestors = ancestors ?? new Set<object>();
  activeAncestors.add(value);
  try {
    const out: Record<string, unknown> = {};
    let failed = false;
    for (const key of Object.keys(value)) {
      const entry = value[key];
      collector.pushSegment(key);
      let sanitized: unknown;
      try {
        sanitized = sanitizeJsonForEncode(entry, collector, activeAncestors);
      } finally {
        collector.popSegment();
      }
      if (sanitized === INVALID) failed = true;
      else if (!failed) writeOwnField(out, key, sanitized);
    }
    return failed ? INVALID : out;
  } finally {
    activeAncestors.delete(value);
  }
}

const defaultJsonStringCodec: Codec<JsonValue, string> = createCodec<JsonValue, string>(
  {
    decode(input, collector): JsonValue | Invalid {
      if (typeof input !== "string") {
        return reportIssue(collector, builtinIssues.typeString());
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(input);
      } catch {
        return reportIssue(collector, builtinIssues.formatJson());
      }
      return input.includes("-") ? normalizeParsedJson(parsed) : (parsed as JsonValue);
    },
    encode(input, collector): string | Invalid {
      const sanitized = sanitizeJsonForEncode(input, collector);
      if (sanitized === INVALID) return INVALID;
      return JSON.stringify(sanitized);
    },
  },
  { kind: "json" },
);

/** JSON 文本与纯 JSON 数据树之间的严格双向编解码器（string ↔ JsonValue，双端归一 -0 → 0） */
export function jsonString(): Codec<JsonValue, string> {
  return defaultJsonStringCodec;
}
