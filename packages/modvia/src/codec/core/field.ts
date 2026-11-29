import { isImmutablePrimitive } from "../../shared/value.ts";
import { assertDescription, assertSource } from "./guards.ts";
import type { Codec, Field } from "./namespace.ts";
import type { CodecOrField, FieldPresence, LiteralValue, StandardField } from "./types.ts";

const constantFallbackFields = new WeakSet<object>();

/** Field 的完整槽位状态：每次修饰都基于它派生新的不可变实例 */
export interface FieldSpec {
  readonly codec: Codec<unknown, unknown>;
  readonly source: string | undefined;
  readonly presence: FieldPresence;
  readonly description?: string | undefined;
  readonly fallback?: (() => unknown) | undefined;
  readonly constantFallback?: boolean | undefined;
}

function assertFieldThis(self: unknown): asserts self is FieldImpl {
  if (!(self instanceof FieldImpl)) {
    throw new TypeError("Field builder methods must be called on a standard Field instance");
  }
}

/**
 * 对象属性槽位描述符
 *
 * @description 实例冻结不可变；修饰方法位于冻结原型并校验接收者 this
 */
class FieldImpl {
  readonly [Symbol.toStringTag] = "modvia.Field";
  readonly codec: Codec<unknown, unknown>;
  readonly source: string | undefined;
  readonly presence: FieldPresence;
  readonly description: string | undefined;
  readonly fallback: (() => unknown) | undefined;

  constructor(spec: FieldSpec) {
    this.codec = spec.codec;
    this.source = spec.source;
    this.presence = spec.presence;
    this.description = spec.description;
    this.fallback = spec.presence === "defaulted" ? spec.fallback : undefined;
    if (spec.presence === "defaulted" && spec.constantFallback === true) {
      constantFallbackFields.add(this);
    }
  }

  alias(source: string): FieldImpl {
    assertFieldThis(this);
    assertSource(source);
    return this.#with({ source });
  }

  optional(): FieldImpl {
    assertFieldThis(this);
    return this.presence === "optional" ? this : this.#with({ presence: "optional" });
  }

  required(): FieldImpl {
    assertFieldThis(this);
    return this.presence === "required" ? this : this.#with({ presence: "required" });
  }

  default(provider: unknown): FieldImpl {
    assertFieldThis(this);
    const parsed = parseDefaultProvider(provider);
    return this.#with({
      presence: "defaulted",
      fallback: parsed.fallback,
      constantFallback: parsed.constant,
    });
  }

  or(...values: readonly LiteralValue[]): FieldImpl {
    assertFieldThis(this);
    return this.#with({ codec: this.codec.or(...(values as [LiteralValue])) });
  }

  nullable(): FieldImpl {
    assertFieldThis(this);
    return this.#with({ codec: this.codec.nullable() });
  }

  describe(description: string): FieldImpl {
    assertFieldThis(this);
    assertDescription(description);
    return this.#with({ description });
  }

  #with(patch: Partial<FieldSpec>): FieldImpl {
    return instantiateField({
      codec: this.codec,
      source: this.source,
      presence: this.presence,
      description: this.description,
      fallback: this.fallback,
      constantFallback: constantFallbackFields.has(this),
      ...patch,
    });
  }
}

Object.freeze(FieldImpl.prototype);

function instantiateField(spec: FieldSpec): FieldImpl {
  const field = new FieldImpl(spec);
  Object.freeze(field);
  return field;
}

export function isConstantFallbackField(field: object): boolean {
  return constantFallbackFields.has(field);
}

/** 由完整槽位状态构造不可变 Field 描述符 */
export function createField<
  T,
  Encoded,
  Source extends string | undefined,
  Presence extends FieldPresence,
>(
  spec: FieldSpec & {
    readonly codec: Codec<T, Encoded>;
    readonly source: Source;
    readonly presence: Presence;
  },
): Field<T, Encoded, Source, Presence> {
  return instantiateField(spec) as unknown as Field<T, Encoded, Source, Presence>;
}

/** 判断目标值是否为标准 Field 实例 */
export function isFieldInstance(
  value: unknown,
): value is Field<unknown, unknown, string | undefined, FieldPresence> {
  return value instanceof FieldImpl;
}

/** 判断目标值是否为带外部键名与缺省性元数据的标准 Field 描述符 */
export function isField<T, Encoded>(
  value: CodecOrField<T, Encoded>,
): value is StandardField<T, Encoded, string | undefined, FieldPresence>;
export function isField(
  value: unknown,
): value is StandardField<unknown, unknown, string | undefined, FieldPresence>;
export function isField(
  value: unknown,
): value is StandardField<unknown, unknown, string | undefined, FieldPresence> {
  return value instanceof FieldImpl;
}

/** 规范化默认值提供器：不可变原始值（含 bigint / symbol）直接包装并标记为常量，引用值须通过工厂函数提供 */
export function parseDefaultProvider<T>(provider: unknown): {
  readonly fallback: () => T;
  readonly constant: boolean;
} {
  if (typeof provider === "function") {
    return { fallback: provider as () => T, constant: false };
  }
  if (isImmutablePrimitive(provider)) {
    const normalized = Object.is(provider, -0) ? 0 : provider;
    return { fallback: () => normalized as T, constant: true };
  }
  throw new TypeError(
    "Non-primitive default values must be provided via a factory function () => value",
  );
}
