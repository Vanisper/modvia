import {
  Codec,
  type CodecContext,
  type Failed,
  type IssueParams,
  type PathSegment,
} from "modvia/codec";
import {
  $ZodAsyncError,
  $ZodEncodeError,
  globalRegistry,
  safeEncode,
  safeParse,
  toJSONSchema,
  type $ZodIssue,
  type $ZodType,
  type input,
  type output,
} from "zod/v4/core";

/** 编译期拦截顶层隐式 unknown 强转（如 z.coerce.* 与 z.preprocess），保留显式 z.unknown() / z.any() 对称透传 */
export type ReversibleZodSchema<S extends $ZodType> = [unknown] extends [input<S>]
  ? [unknown] extends [output<S>]
    ? S
    : never
  : S;

function setSafeOwnProperty(
  target: Record<string, unknown>,
  key: PropertyKey,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * 将对称 Zod v4 Schema 或双向 `z.codec` 桥接为标准 Modvia `Codec<Output, Input>`
 *
 * @description 兼容 `"zod"` 与 `"zod/mini"`；定义期与运行期拦截单向 `.transform()`、隐式 `z.coerce.*`、内层 `.default()` / `.prefault()`、吞错 `.catch()`、`z.function()` 与 `z.promise()`，双端归一 `-0 → 0`，并自动提取 `globalRegistry` 描述与 JSON Schema 元数据
 */
export function zodCodec<S extends $ZodType>(
  schema: S & ReversibleZodSchema<S>,
): Codec<output<S>, input<S>> {
  if (!isZodNode(schema)) {
    throw new TypeError("zodCodec requires a Zod v4 schema instance");
  }
  const baseVisited = new Set<object>();
  const deferredLazyGetters: Array<() => unknown> = [];
  assertReversibleZodSchema(schema, baseVisited, deferredLazyGetters);

  let lazyVerified = deferredLazyGetters.length === 0;
  let cachedLazyError: unknown;

  const ensureDeferredLazyVerified = (): void => {
    if (lazyVerified) return;
    if (cachedLazyError !== undefined) throw cachedLazyError;
    const localVisited = new Set(baseVisited);
    const queue = [...deferredLazyGetters];
    try {
      for (let i = 0; i < queue.length; i++) {
        const resolved = queue[i]!();
        if (isZodNode(resolved)) {
          assertReversibleZodSchema(resolved, localVisited, queue);
        }
      }
      lazyVerified = true;
    } catch (error) {
      cachedLazyError = error;
      throw error;
    }
  };

  const description = extractDescription(schema);
  const encodedSchema = tryExportZodJsonSchema(schema, "input", description);
  const decodedSchema = tryExportZodJsonSchema(schema, "output", description);

  return Codec.define<output<S>, input<S>>({
    decode(rawInput, context) {
      ensureDeferredLazyVerified();
      const result = runZodStep(() => safeParse(schema, rawInput));
      if (!result.success) {
        return reportZodIssues(result.error.issues, context);
      }
      return normalizeNegativeZero(result.data) as output<S>;
    },
    encode(domainValue, context) {
      ensureDeferredLazyVerified();
      const result = runZodStep(() => safeEncode(schema, domainValue as output<S>));
      if (!result.success) {
        return reportZodIssues(result.error.issues, context);
      }
      return normalizeNegativeZero(result.data) as input<S>;
    },
    descriptor: {
      kind: "custom",
      format: "zod",
      ...(description !== undefined ? { description } : {}),
      ...(encodedSchema !== undefined ? { encodedSchema } : {}),
      ...(decodedSchema !== undefined ? { decodedSchema } : {}),
    },
  });
}

function extractDescription(schema: $ZodType): string | undefined {
  const direct = (schema as { readonly description?: unknown }).description;
  if (typeof direct === "string") return direct;
  const meta = globalRegistry.get(schema);
  if (meta !== undefined && typeof meta.description === "string") {
    return meta.description;
  }
  return undefined;
}

function hasDocumentLocalRef(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(hasDocumentLocalRef);
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    if ("$defs" in record || "definitions" in record) return true;
    if (typeof record.$ref === "string" && record.$ref.startsWith("#")) return true;
    return Object.keys(record).some((key) => hasDocumentLocalRef(record[key]));
  }
  return false;
}

function tryExportZodJsonSchema(
  schema: $ZodType,
  io: "input" | "output",
  outerDescription: string | undefined,
): Readonly<Record<string, unknown>> | undefined {
  try {
    const generated = toJSONSchema(schema, { io }) as Record<string, unknown>;
    // 含有根相对 $ref ("#" / "#/$defs/...") 的片段在嵌入外层 Model 后指向会发生偏移，保守省略以防产出悬空引用
    if (hasDocumentLocalRef(generated)) {
      return undefined;
    }
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(generated)) {
      if (key === "$schema") continue;
      if (key === "description" && value === outerDescription) continue;
      setSafeOwnProperty(cleaned, key, value);
    }
    return cleaned;
  } catch {
    return undefined;
  }
}

function isPlainRecordPrototype(proto: object | null): boolean {
  return proto === Object.prototype || proto === null;
}

function hasNegativeZero(value: unknown, seen?: Set<object>): boolean {
  if (typeof value === "number") return Object.is(value, -0);
  if (typeof value !== "object" || value === null) return false;
  const activeSeen = seen ?? new Set<object>();
  if (activeSeen.has(value)) return false;
  activeSeen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasNegativeZero(item, activeSeen));
  }
  if (value instanceof Map) {
    for (const [k, v] of value) {
      if (hasNegativeZero(k, activeSeen) || hasNegativeZero(v, activeSeen)) return true;
    }
    return false;
  }
  if (value instanceof Set) {
    for (const item of value) {
      if (hasNegativeZero(item, activeSeen)) return true;
    }
    return false;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  if (isPlainRecordPrototype(proto)) {
    const record = value as Record<PropertyKey, unknown>;
    for (const key of Reflect.ownKeys(record)) {
      const desc = Object.getOwnPropertyDescriptor(record, key);
      if (desc?.enumerable && "value" in desc && hasNegativeZero(desc.value, activeSeen)) {
        return true;
      }
    }
  }
  return false;
}

function replaceNegativeZero(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  if (typeof value === "number") return value === 0 ? 0 : value;
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value);
  const wasFrozen = Object.isFrozen(value);
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (let i = 0; i < value.length; i++) {
      copy.push(replaceNegativeZero(value[i], seen));
    }
    return wasFrozen ? Object.freeze(copy) : copy;
  }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();
    seen.set(value, copy);
    for (const [k, v] of value) {
      copy.set(replaceNegativeZero(k, seen), replaceNegativeZero(v, seen));
    }
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();
    seen.set(value, copy);
    for (const item of value) {
      copy.add(replaceNegativeZero(item, seen));
    }
    return copy;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  if (isPlainRecordPrototype(proto)) {
    const source = value as Record<PropertyKey, unknown>;
    const copy: Record<PropertyKey, unknown> = proto === null ? Object.create(null) : {};
    seen.set(value, copy);
    for (const key of Reflect.ownKeys(source)) {
      const desc = Object.getOwnPropertyDescriptor(source, key);
      if (desc?.enumerable && "value" in desc) {
        setSafeOwnProperty(
          copy as Record<string, unknown>,
          key,
          replaceNegativeZero(desc.value, seen),
        );
      }
    }
    return wasFrozen ? Object.freeze(copy) : copy;
  }
  return value;
}

function normalizeNegativeZero<T>(value: T): T {
  return hasNegativeZero(value) ? (replaceNegativeZero(value) as T) : value;
}

function runZodStep<R>(execute: () => R): R {
  try {
    return execute();
  } catch (error) {
    if (error instanceof $ZodAsyncError) {
      throw new TypeError("zodCodec only supports synchronous Zod schemas and refinements", {
        cause: error,
      });
    }
    if (error instanceof $ZodEncodeError) {
      throw new TypeError(
        "zodCodec encountered an irreversible Zod node during encode; use z.codec(...) instead",
        { cause: error },
      );
    }
    throw error;
  }
}

const IGNORED_ZOD_ISSUE_KEYS = new Set(["code", "path", "message", "input"]);

function isSafeParamScalar(value: unknown): value is string | number | boolean | bigint | null {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  );
}

function sanitizeParamValue(value: unknown, depth = 0): unknown {
  if (isSafeParamScalar(value)) {
    return Object.is(value, -0) ? 0 : value;
  }
  if (depth > 3) return undefined;
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const entry of value) {
      const sanitized = sanitizeParamValue(entry, depth + 1);
      if (sanitized === undefined) return undefined;
      items.push(sanitized);
    }
    return items;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    isPlainRecordPrototype(Object.getPrototypeOf(value) as object | null)
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      const sanitized = sanitizeParamValue(v, depth + 1);
      if (sanitized === undefined) return undefined;
      setSafeOwnProperty(out, k, sanitized);
    }
    return out;
  }
  return undefined;
}

function extractZodIssueParams(issue: $ZodIssue): IssueParams | undefined {
  let params: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(issue)) {
    if (IGNORED_ZOD_ISSUE_KEYS.has(key) || value === undefined) continue;
    const sanitized = sanitizeParamValue(value);
    if (sanitized !== undefined) {
      params ??= {};
      setSafeOwnProperty(params, key, sanitized);
    }
  }
  return params;
}

function reportZodIssues(issues: readonly $ZodIssue[], context: CodecContext): Failed {
  let failed: Failed | undefined;
  for (const issue of issues) {
    const code =
      typeof issue.code === "string" && issue.code.length > 0 ? `zod.${issue.code}` : "zod.invalid";
    const params = extractZodIssueParams(issue);
    failed = context.issue({
      code,
      message: issue.message,
      path: normalizeZodPath(issue.path),
      params,
    });
  }
  return failed ?? context.issue({ code: "zod.invalid", message: "Validation failed" });
}

function normalizeZodPath(rawPath: readonly PropertyKey[]): readonly PathSegment[] | undefined {
  if (rawPath.length === 0) return undefined;
  return rawPath.map((segment) => (typeof segment === "symbol" ? String(segment) : segment));
}

interface ZodNodeLike {
  readonly _zod: {
    readonly def: Record<string, unknown> & {
      readonly type?: unknown;
      readonly coerce?: unknown;
      readonly checks?: unknown;
    };
  };
}

function isZodNode(value: unknown): value is ZodNodeLike {
  if (typeof value !== "object" || value === null || !("_zod" in value)) {
    return false;
  }
  const internals = (value as { readonly _zod?: unknown })._zod;
  if (typeof internals !== "object" || internals === null || !("def" in internals)) {
    return false;
  }
  const def = (internals as { readonly def?: unknown }).def;
  return typeof def === "object" && def !== null;
}

function assertShapeReversible(
  shape: unknown,
  visited: Set<object>,
  deferredLazyGetters: Array<() => unknown>,
): void {
  if (typeof shape !== "object" || shape === null) return;
  const record = shape as Record<PropertyKey, unknown>;
  for (const key of Reflect.ownKeys(record)) {
    const child = record[key];
    if (isZodNode(child)) {
      assertReversibleZodSchema(child, visited, deferredLazyGetters);
    }
  }
}

function assertReversibleZodSchema(
  node: ZodNodeLike,
  visited: Set<object>,
  deferredLazyGetters: Array<() => unknown>,
): void {
  if (visited.has(node)) return;
  visited.add(node);

  const def = node._zod.def;
  const kind = def.type;

  if (def.coerce === true) {
    throw new TypeError(
      `zodCodec rejects implicit coercion schema "z.coerce.${String(kind)}"; use explicit z.codec(...) or Modvia codecs instead`,
    );
  }

  if (Array.isArray(def.checks)) {
    for (const checkEntry of def.checks) {
      if (isZodNode(checkEntry)) {
        const checkDef = checkEntry._zod.def;
        if (isZodNode(checkDef.schema)) {
          assertReversibleZodSchema(checkDef.schema, visited, deferredLazyGetters);
        }
        assertShapeReversible(checkDef.shape, visited, deferredLazyGetters);
      }
    }
  }

  switch (kind) {
    case "transform":
      throw new TypeError(
        "zodCodec rejects unidirectional .transform() / z.preprocess(); use bidirectional z.codec(...) or Modvia Codec.define instead",
      );
    case "catch":
      throw new TypeError(
        "zodCodec rejects error-swallowing .catch() schemas because they break validation failure semantics",
      );
    case "default":
    case "prefault":
      throw new TypeError(
        `zodCodec rejects inner Zod .${kind}() because asymmetric defaults break round-trip convergence; apply Modvia .default(...) on the resulting Codec instead`,
      );
    case "success":
      throw new TypeError(
        "zodCodec rejects unidirectional z.success() schemas because boolean results cannot be encoded back",
      );
    case "promise":
      throw new TypeError(
        "zodCodec rejects async z.promise() schemas; Modvia codecs execute synchronously",
      );
    case "function":
      throw new TypeError(
        "zodCodec rejects z.function() schemas because function wrappers cannot be symmetrically encoded",
      );
    case "lazy": {
      const getter = def.getter;
      if (typeof getter === "function") {
        try {
          const resolved = (getter as () => unknown)();
          if (isZodNode(resolved)) {
            assertReversibleZodSchema(resolved, visited, deferredLazyGetters);
          }
        } catch (error) {
          if (error instanceof ReferenceError) {
            deferredLazyGetters.push(getter as () => unknown);
          } else {
            throw error;
          }
        }
      }
      return;
    }
    case "object": {
      assertShapeReversible(def.shape, visited, deferredLazyGetters);
      if (isZodNode(def.catchall)) {
        assertReversibleZodSchema(def.catchall, visited, deferredLazyGetters);
      }
      return;
    }
    case "array": {
      if (isZodNode(def.element)) {
        assertReversibleZodSchema(def.element, visited, deferredLazyGetters);
      }
      return;
    }
    case "tuple": {
      if (Array.isArray(def.items)) {
        for (const item of def.items) {
          if (isZodNode(item)) {
            assertReversibleZodSchema(item, visited, deferredLazyGetters);
          }
        }
      }
      if (isZodNode(def.rest)) {
        assertReversibleZodSchema(def.rest, visited, deferredLazyGetters);
      }
      return;
    }
    case "record":
    case "map": {
      if (isZodNode(def.keyType)) {
        assertReversibleZodSchema(def.keyType, visited, deferredLazyGetters);
      }
      if (isZodNode(def.valueType)) {
        assertReversibleZodSchema(def.valueType, visited, deferredLazyGetters);
      }
      return;
    }
    case "set": {
      if (isZodNode(def.valueType)) {
        assertReversibleZodSchema(def.valueType, visited, deferredLazyGetters);
      }
      return;
    }
    case "union": {
      if (Array.isArray(def.options)) {
        for (const option of def.options) {
          if (isZodNode(option)) {
            assertReversibleZodSchema(option, visited, deferredLazyGetters);
          }
        }
      }
      return;
    }
    case "intersection": {
      if (isZodNode(def.left)) {
        assertReversibleZodSchema(def.left, visited, deferredLazyGetters);
      }
      if (isZodNode(def.right)) {
        assertReversibleZodSchema(def.right, visited, deferredLazyGetters);
      }
      return;
    }
    case "optional":
    case "nullable":
    case "readonly":
    case "nonoptional": {
      if (isZodNode(def.innerType)) {
        assertReversibleZodSchema(def.innerType, visited, deferredLazyGetters);
      }
      return;
    }
    case "pipe": {
      if (isZodNode(def.in)) {
        assertReversibleZodSchema(def.in, visited, deferredLazyGetters);
      }
      if (isZodNode(def.out)) {
        assertReversibleZodSchema(def.out, visited, deferredLazyGetters);
      }
      return;
    }
    default:
      return;
  }
}
