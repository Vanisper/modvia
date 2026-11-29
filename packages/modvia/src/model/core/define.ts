import {
  CodecImpl,
  rebuildWithDescription,
  rebuildWithStandard,
  stripStandard,
  type StandardExtension,
} from "../../codec/core/codec.ts";
import { INVALID, type IssueCollector } from "../../codec/core/collector.ts";
import { compact } from "../../codec/core/descriptor.ts";
import { isFieldInstance } from "../../codec/core/field.ts";
import { validateDomainValue, type Kernel } from "../../codec/core/internals.ts";
import { builtinIssues, reportIssue, reportIssueAt } from "../../codec/core/issues.ts";
import type { CodecOrField } from "../../codec/core/types.ts";
import { isObject, isPlainObject, writeOwnField } from "../../shared/object.ts";
import { isImmutablePrimitive } from "../../shared/value.ts";
import type { Alias, AliasKind } from "./alias.ts";
import {
  assertModelEntry,
  entryToField,
  missingField,
  readModelField,
  resolveFields,
  type ResolvedField,
} from "./fields.ts";
import type { FieldRecord } from "./types.ts";

/** 模型的完整不可变状态：字段表（已绑定别名）、模型级 alias 策略、单层严格边界、实例工厂与说明 */
interface ModelSpec {
  readonly fields: FieldRecord;
  readonly alias?: Alias<AliasKind> | undefined;
  readonly strict: boolean;
  readonly factory?: ((data: unknown) => unknown) | undefined;
  readonly description?: string | undefined;
  /** Standard Schema 扩展属性：只属于当前实例，任何派生都不继承 */
  readonly standard?: StandardExtension | undefined;
}

export type PreReadModelEncoder = (
  input: Record<string, unknown>,
  collector: IssueCollector,
  preReadKey: string,
  preReadValue: unknown,
) => unknown;

const preReadEncoders = new WeakMap<object, PreReadModelEncoder>();

/** 供 Model.union 编码阶段复用已读取的判别字段值，避免二次触发原型 getter */
export function preReadEncoderOf(model: object): PreReadModelEncoder | undefined {
  return preReadEncoders.get(model);
}

function assertModelThis(self: unknown): asserts self is ModelImpl {
  if (!(self instanceof ModelImpl)) {
    throw new TypeError("Model methods must be called on a standard Model instance");
  }
}

/**
 * 领域模型实现
 *
 * @description 结构派生（pick / omit / partial / extend）继承模型级 alias 与 strict 边界并重置工厂与说明；
 * 同阶派生（strict / describe / withFactory）只改写 spec 中对应槽位
 */
class ModelImpl extends CodecImpl {
  readonly fields: FieldRecord;
  readonly #spec: ModelSpec;

  constructor(spec: ModelSpec) {
    const resolved = resolveFields(spec.fields);
    super(
      modelKernel(resolved, spec),
      compact({
        kind: "model" as const,
        fields: spec.fields,
        strict: spec.strict,
        description: spec.description,
      }),
      spec.standard,
    );
    this.fields = spec.fields;
    this.#spec = spec;
    preReadEncoders.set(this, (input, collector, preReadKey, preReadValue) =>
      encodeModelObject(resolved, input, collector, preReadKey, preReadValue),
    );
  }

  pick(...keys: readonly string[]): ModelImpl {
    assertModelThis(this);
    const picked: Record<string, CodecOrField> = {};
    for (const key of this.#knownKeys(keys)) {
      writeOwnField(picked, key, this.fields[key]);
    }
    return this.#derive(picked);
  }

  omit(...keys: readonly string[]): ModelImpl {
    assertModelThis(this);
    const excluded = new Set(this.#knownKeys(keys));
    return this.#derive(this.#mapFields((key, entry) => (excluded.has(key) ? undefined : entry)));
  }

  partial(...keys: readonly string[]): ModelImpl {
    assertModelThis(this);
    const selected = keys.length === 0 ? undefined : new Set(this.#knownKeys(keys));
    return this.#derive(
      this.#mapFields((key, entry) =>
        selected === undefined || selected.has(key) ? entryToField(entry, key).optional() : entry,
      ),
    );
  }

  extend(extraFields: FieldRecord): ModelImpl {
    assertModelThis(this);
    if (!isPlainObject(extraFields)) {
      throw new TypeError("extend requires a plain fields object");
    }
    const merged = this.#mapFields((_key, entry) => entry);
    const { alias } = this.#spec;
    for (const [key, rawEntry] of Object.entries(extraFields)) {
      const entry = assertModelEntry(rawEntry, key);
      writeOwnField(merged, key, alias === undefined ? entry : bindAlias(key, entry, alias));
    }
    return this.#derive(merged);
  }

  strict(): ModelImpl {
    assertModelThis(this);
    if (this.#spec.strict && this.#spec.standard === undefined) return this;
    return instantiateModel({ ...this.#derivable(), strict: true });
  }

  withFactory(factory: (data: unknown) => unknown): ModelImpl {
    assertModelThis(this);
    if (typeof factory !== "function") {
      throw new TypeError("withFactory requires a factory function");
    }
    return instantiateModel({ ...this.#derivable(), factory });
  }

  override [rebuildWithDescription](description: string): ModelImpl {
    return instantiateModel({ ...this.#derivable(), description });
  }

  override [rebuildWithStandard](standard: StandardExtension): ModelImpl {
    return instantiateModel({
      ...this.#spec,
      standard: Object.freeze({ ...this.#spec.standard, ...standard }),
    });
  }

  override [stripStandard](): ModelImpl {
    return instantiateModel(this.#derivable());
  }

  /** 同阶派生沿用的 spec：Standard Schema 扩展只属于当前实例，不随派生传播 */
  #derivable(): ModelSpec {
    const { standard: _instanceOnly, ...spec } = this.#spec;
    return spec;
  }

  #knownKeys(keys: readonly unknown[]): string[] {
    return keys.map((rawKey) => {
      const key = String(rawKey);
      if (!Object.hasOwn(this.fields, key)) {
        throw new RangeError(`Unknown model field: ${key}`);
      }
      return key;
    });
  }

  #mapFields(
    transform: (key: string, entry: CodecOrField) => CodecOrField | undefined,
  ): Record<string, CodecOrField> {
    const next: Record<string, CodecOrField> = {};
    for (const [key, entry] of Object.entries(this.fields)) {
      const mapped = transform(key, entry);
      if (mapped !== undefined) writeOwnField(next, key, mapped);
    }
    return next;
  }

  #derive(fields: Record<string, CodecOrField>): ModelImpl {
    return instantiateModel({
      fields: Object.freeze(fields),
      alias: this.#spec.alias,
      strict: this.#spec.strict,
    });
  }
}

Object.freeze(ModelImpl.prototype);

function instantiateModel(spec: ModelSpec): ModelImpl {
  const model = new ModelImpl(spec);
  Object.freeze(model);
  return model;
}

function bindAlias(key: string, entry: CodecOrField, alias: Alias<AliasKind>): CodecOrField {
  if (isFieldInstance(entry)) {
    return entry.source !== undefined ? entry : entry.alias(alias.mapKey(key));
  }
  return (entry as unknown as CodecImpl).alias(alias.mapKey(key));
}

function validateAliasOption(alias: unknown): Alias<AliasKind> | undefined {
  if (alias === undefined) return undefined;
  if (
    typeof alias !== "object" ||
    alias === null ||
    typeof (alias as Partial<Alias>).mapKey !== "function"
  ) {
    throw new TypeError("Model.define alias must be a valid Alias strategy");
  }
  return alias as Alias<AliasKind>;
}

/** 内部定义入口：快照复制自有字符串键字段表、应用可选模型级别名策略并构造不可变模型 */
export function defineModelImpl(options: unknown): unknown {
  if (!isPlainObject(options) || !isPlainObject(options.fields)) {
    throw new TypeError("Model.define requires an options object with a plain fields map");
  }
  const alias = validateAliasOption(options.alias);
  const fieldsSnapshot: Record<string, CodecOrField> = {};
  for (const [key, rawEntry] of Object.entries(options.fields)) {
    const entry = assertModelEntry(rawEntry, key);
    writeOwnField(fieldsSnapshot, key, alias === undefined ? entry : bindAlias(key, entry, alias));
  }
  return instantiateModel({
    fields: Object.freeze(fieldsSnapshot),
    alias,
    strict: false,
  });
}

function modelKernel(resolved: readonly ResolvedField[], spec: ModelSpec): Kernel {
  const knownSources = spec.strict ? new Set(resolved.map((field) => field.source)) : undefined;
  const { factory } = spec;
  return {
    decode: (input, collector) => decodeModel(resolved, knownSources, factory, input, collector),
    encode: (input, collector) => encodeModel(resolved, input, collector),
    canonicalize: (input, collector) => canonicalizeModel(resolved, factory, input, collector),
  };
}

function resolveDefaultFieldValue(field: ResolvedField, collector: IssueCollector): unknown {
  if (field.hasCachedDefault) {
    return field.cachedDefault;
  }
  collector.pushSegment(field.source);
  let defaulted: unknown;
  try {
    defaulted = validateDomainValue(field.kernel, field.fallback!(), collector);
  } finally {
    collector.popSegment();
  }
  if (defaulted !== INVALID && field.constantFallback && isImmutablePrimitive(defaulted)) {
    field.cachedDefault = defaulted;
    field.hasCachedDefault = true;
  }
  return defaulted;
}

function applyFactory(
  data: Record<string, unknown>,
  factory: ((data: unknown) => unknown) | undefined,
): unknown {
  if (factory === undefined) return data;
  const constructed = factory(data);
  if (!isObject(constructed)) {
    throw new TypeError("Model factory must return a non-array object");
  }
  return constructed;
}

function decodeModel(
  fields: readonly ResolvedField[],
  knownSources: ReadonlySet<string> | undefined,
  factory: ((data: unknown) => unknown) | undefined,
  input: unknown,
  collector: IssueCollector,
): unknown {
  if (!isPlainObject(input)) {
    return reportIssue(collector, builtinIssues.typeObject());
  }

  const data: Record<string, unknown> = {};
  let failed = false;

  for (const field of fields) {
    const { source } = field;
    const hasKey = Object.hasOwn(input, source);
    const rawValue = hasKey ? input[source] : undefined;

    if (!hasKey || (rawValue === undefined && field.presence !== "required")) {
      if (field.presence === "optional") continue;
      if (field.fallback !== undefined) {
        const defaulted = resolveDefaultFieldValue(field, collector);
        if (defaulted === INVALID) failed = true;
        else if (!failed) writeOwnField(data, field.key, defaulted);
        continue;
      }
      reportIssueAt(collector, source, builtinIssues.objectMissingKey(source, "decode"));
      failed = true;
      continue;
    }

    collector.pushSegment(source);
    let decoded: unknown;
    try {
      decoded = field.kernel.decode(rawValue, collector);
    } finally {
      collector.popSegment();
    }
    if (decoded === INVALID) failed = true;
    else if (!failed) writeOwnField(data, field.key, decoded);
  }

  if (knownSources !== undefined) {
    for (const rawKey of Object.keys(input)) {
      if (!knownSources.has(rawKey)) {
        reportIssueAt(collector, rawKey, builtinIssues.objectUnknownKey(rawKey));
        failed = true;
      }
    }
  }

  if (failed) return INVALID;
  return applyFactory(data, factory);
}

function canonicalizeModel(
  fields: readonly ResolvedField[],
  factory: ((data: unknown) => unknown) | undefined,
  input: unknown,
  collector: IssueCollector,
): unknown {
  if (!isObject(input)) {
    return reportIssue(collector, builtinIssues.typeObject("model"));
  }

  const data: Record<string, unknown> = {};
  let failed = false;

  for (const field of fields) {
    const rawValue = readModelField(input, field.key);
    if (rawValue === missingField || (rawValue === undefined && field.presence !== "required")) {
      if (field.presence === "optional") continue;
      if (field.fallback !== undefined && rawValue === undefined) {
        const defaulted = resolveDefaultFieldValue(field, collector);
        if (defaulted === INVALID) failed = true;
        else if (!failed) writeOwnField(data, field.key, defaulted);
        continue;
      }
      reportIssueAt(
        collector,
        field.source,
        builtinIssues.objectMissingKey(field.source, "decode"),
      );
      failed = true;
      continue;
    }

    collector.pushSegment(field.source);
    let canonical: unknown;
    try {
      canonical = validateDomainValue(field.kernel, rawValue, collector);
    } finally {
      collector.popSegment();
    }
    if (canonical === INVALID) failed = true;
    else if (!failed) writeOwnField(data, field.key, canonical);
  }

  if (failed) return INVALID;
  return applyFactory(data, factory);
}

function encodeModel(
  fields: readonly ResolvedField[],
  input: unknown,
  collector: IssueCollector,
): unknown {
  if (!isObject(input)) {
    return reportIssue(collector, builtinIssues.typeObject("model"));
  }
  return encodeModelObject(fields, input, collector);
}

function encodeModelObject(
  fields: readonly ResolvedField[],
  input: Record<string, unknown>,
  collector: IssueCollector,
  preReadKey?: string,
  preReadValue?: unknown,
): unknown {
  const output: Record<string, unknown> = {};
  let failed = false;

  for (const field of fields) {
    const { key } = field;
    const value = key === preReadKey ? preReadValue : readModelField(input, key);
    if (value === missingField) {
      if (field.presence !== "optional") {
        reportIssueAt(collector, key, builtinIssues.objectMissingKey(key, "encode"));
        failed = true;
      }
      continue;
    }
    if (value === undefined && field.presence === "optional") {
      continue;
    }

    collector.pushSegment(key);
    let encoded: unknown;
    try {
      encoded = field.kernel.encode(value, collector);
      // 当底层 Codec 允许 undefined（如 unknown().default(fallback)）且输入值为 undefined 时，
      // 对齐解码端「undefined 触发默认值」的语义，一步收敛至规范默认值再编码写出
      if (encoded === undefined && field.presence === "defaulted" && field.fallback !== undefined) {
        const fallbackValue = field.fallback();
        if (fallbackValue !== undefined) {
          const canonical = validateDomainValue(field.kernel, fallbackValue, collector);
          encoded = canonical === INVALID ? INVALID : field.kernel.encode(canonical, collector);
        }
      }
    } finally {
      collector.popSegment();
    }
    if (encoded === INVALID) failed = true;
    else if (!failed) writeOwnField(output, field.source, encoded);
  }

  return failed ? INVALID : output;
}
