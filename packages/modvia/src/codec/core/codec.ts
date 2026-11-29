import { isPlainObject } from "../../shared/object.ts";
import { deduplicateLiterals } from "../../shared/value.ts";
import { freezeIssueParams, INVALID, IssueCollector } from "./collector.ts";
import {
  buildRefinedDescriptor,
  compact,
  getRefinedState,
  pathMapperOf,
  setRefinedState,
} from "./descriptor.ts";
import { createTrustedValidationError } from "./errors.ts";
import { createField, parseDefaultProvider } from "./field.ts";
import {
  assertDescription,
  assertFunction,
  assertLiterals,
  assertSource,
  assertValueCodec,
} from "./guards.ts";
import {
  descriptorOf,
  isRegisteredCodec,
  kernelOf,
  registerCodec,
  type Kernel,
  type Step,
} from "./internals.ts";
import { checkKernel, literalKernel, normalizeKernel, pipeKernel, refineKernel } from "./kernel.ts";
import type { Codec, Field } from "./namespace.ts";
import type {
  CodecContext,
  CodecDescriptor,
  CodecRefinement,
  IssueCode,
  IssueParams,
  LiteralValue,
  SafeResult,
  StandardCodec,
  StandardSchemaV1,
} from "./types.ts";

/** 子类重建钩子：describe 统一委托给它，由各类按自身完整状态派生同阶新实例 */
export const rebuildWithDescription = Symbol("modvia.rebuildWithDescription");
/** 子类重建钩子：以合并的 Standard Schema 扩展属性重建当前实例（扩展只属于该实例，后续派生不继承） */
export const rebuildWithStandard = Symbol("modvia.rebuildWithStandard");
/** 子类重建钩子：剥离实例专属的 Standard Schema 扩展（供幂等派生方法如 brand / strict 保持一致剥离语义） */
export const stripStandard = Symbol("modvia.stripStandard");
/** 子类管道钩子：a.pipe(b) 统一委托给 b，带自有方法的族借此把 a 接入上游槽而非转发方法 */
export const prependUpstream = Symbol("modvia.prependUpstream");

interface OrKernelState {
  readonly base: CodecImpl;
  readonly literals: readonly LiteralValue[];
  readonly description?: string | undefined;
}

/** 内部创建的 .or() 节点注册表，防止用户自定义 descriptor: { kind: "or" } 被误合并 */
const orStates = new WeakMap<CodecImpl, OrKernelState>();

function assertCodecThis(self: unknown): asserts self is CodecImpl {
  if (!isRegisteredCodec(self)) {
    throw new TypeError("Codec builder methods must be called on a standard Codec instance");
  }
}

/**
 * 标准 Codec 实现基类
 *
 * @description 执行方法（2×2 矩阵及 safe 变体）为构造期绑定的自有属性，可解构独立调用；
 * 构建方法位于原型并严格校验接收者 this；内核与描述符登记在模块私有表中，实例本身冻结不可变
 */
export class CodecImpl {
  readonly decode: (input: unknown) => unknown;
  readonly encode: (input: unknown) => unknown;
  readonly safeDecode: (input: unknown) => SafeResult<unknown>;
  readonly safeEncode: (input: unknown) => SafeResult<unknown>;
  readonly parse: (input: unknown) => unknown;
  readonly dump: (input: unknown) => unknown;
  readonly safeParse: (input: unknown) => SafeResult<unknown>;
  readonly safeDump: (input: unknown) => SafeResult<unknown>;
  readonly "~standard": StandardSchemaV1.Props;
  readonly #standardExtension: StandardExtension | undefined;

  constructor(kernel: Kernel, descriptor: CodecDescriptor, standardExtension?: StandardExtension) {
    registerCodec(this, kernel, Object.freeze(descriptor));
    this.#standardExtension = standardExtension;
    const parse = (input: unknown): unknown => runThrowing(kernel.decode, input);
    const dump = (input: unknown): unknown => runThrowing(kernel.encode, input);
    const safeParse = (input: unknown): SafeResult<unknown> => runSafe(kernel.decode, input);
    const safeDump = (input: unknown): SafeResult<unknown> => runSafe(kernel.encode, input);
    this.decode = parse;
    this.parse = parse;
    this.encode = dump;
    this.dump = dump;
    this.safeDecode = safeParse;
    this.safeParse = safeParse;
    this.safeEncode = safeDump;
    this.safeDump = safeDump;
    this["~standard"] = Object.freeze({
      ...standardExtension,
      version: 1,
      vendor: "modvia",
      validate(value: unknown): StandardSchemaV1.Result<unknown> {
        const result = safeParse(value);
        return result.ok ? { value: result.value } : { issues: result.issues };
      },
    });
  }

  check(rule: (value: unknown, context: CodecContext) => void): CodecImpl {
    assertCodecThis(this);
    assertFunction(rule, "check requires a validation function");
    return this.#createRefined(
      checkKernel(kernelOf(this as never), rule, (value) => pathMapperOf(this, value)),
      { kind: "check" },
    );
  }

  refine(
    predicate: (value: unknown) => boolean,
    code: IssueCode,
    message: string,
    params?: IssueParams,
  ): CodecImpl {
    assertCodecThis(this);
    assertFunction(predicate, "refine requires a predicate function");
    if (typeof code !== "string" || code.length === 0) {
      throw new TypeError("refine requires a non-empty error code");
    }
    if (typeof message !== "string") {
      throw new TypeError("refine requires an error message string");
    }
    const frozenParams = freezeIssueParams(params);
    return this.#createRefined(
      refineKernel(kernelOf(this as never), predicate, code, message, frozenParams),
      { kind: "refine", code },
    );
  }

  normalize(fn: (value: unknown) => unknown): CodecImpl {
    assertCodecThis(this);
    assertFunction(fn, "normalize requires a transformation function");
    return this.#createRefined(normalizeKernel(kernelOf(this as never), fn), {
      kind: "normalize",
    });
  }

  brand(): CodecImpl {
    assertCodecThis(this);
    return this.#standardExtension !== undefined ? this[stripStandard]() : this;
  }

  describe(description: string): CodecImpl {
    assertCodecThis(this);
    assertDescription(description);
    return this[rebuildWithDescription](description);
  }

  pipe(next: StandardCodec<unknown, unknown>): CodecImpl {
    assertCodecThis(this);
    assertValueCodec(next, "pipe");
    return (next as unknown as CodecImpl)[prependUpstream](this);
  }

  or(...values: readonly unknown[]): CodecImpl {
    assertCodecThis(this);
    assertLiterals(values, "or");
    return extendWithLiterals(this, values);
  }

  nullable(): CodecImpl {
    assertCodecThis(this);
    return extendWithLiterals(this, [null]);
  }

  alias(source: string): Field<unknown, unknown, string, "required"> {
    assertCodecThis(this);
    assertSource(source);
    return createField({ codec: this as never, source, presence: "required" });
  }

  optional(): Field<unknown, unknown, undefined, "optional"> {
    assertCodecThis(this);
    return createField({ codec: this as never, source: undefined, presence: "optional" });
  }

  default(provider: unknown): Field<unknown, unknown, undefined, "defaulted"> {
    assertCodecThis(this);
    const parsed = parseDefaultProvider(provider);
    return createField({
      codec: this as never,
      source: undefined,
      presence: "defaulted",
      fallback: parsed.fallback,
      constantFallback: parsed.constant,
    });
  }

  #createRefined(kernel: Kernel, refinement: CodecRefinement): CodecImpl {
    const { descriptor, state } = buildRefinedDescriptor(this as never, refinement);
    const next = createCodec(kernel, descriptor);
    setRefinedState(next, state);
    return next;
  }

  [rebuildWithDescription](description: string): CodecImpl {
    const next = createCodec(kernelOf(this as never), { ...descriptorOf(this), description });
    const orState = orStates.get(this);
    if (orState !== undefined) {
      orStates.set(next, { ...orState, description });
    }
    const refinedState = getRefinedState(this);
    if (refinedState !== undefined) {
      setRefinedState(next, { ...refinedState, description });
    }
    return next;
  }

  [rebuildWithStandard](extension: StandardExtension): CodecImpl {
    const merged = Object.freeze({ ...this.#standardExtension, ...extension });
    const next = createCodec(kernelOf(this as never), descriptorOf(this), merged);
    copyInternalNodeState(this, next);
    return next;
  }

  [stripStandard](): CodecImpl {
    const next = createCodec(kernelOf(this as never), descriptorOf(this));
    copyInternalNodeState(this, next);
    return next;
  }

  [prependUpstream](upstream: CodecImpl): CodecImpl {
    return createCodec(pipeKernel(kernelOf(upstream as never), kernelOf(this as never)), {
      kind: "pipe",
      first: upstream as never,
      second: this as never,
    });
  }
}

function copyInternalNodeState(source: CodecImpl, target: CodecImpl): void {
  const orState = orStates.get(source);
  if (orState !== undefined) orStates.set(target, orState);
  const refinedState = getRefinedState(source);
  if (refinedState !== undefined) setRefinedState(target, refinedState);
}

Object.defineProperty(CodecImpl.prototype, Symbol.toStringTag, { value: "modvia.Codec" });
Object.freeze(CodecImpl.prototype);

/** Codec 核心协议成员名（含 Object.prototype 固有属性），自定义链式方法禁止覆盖 */
export const reservedCodecKeys: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  ...Object.getOwnPropertyNames(CodecImpl.prototype),
  "decode",
  "encode",
  "safeDecode",
  "safeEncode",
  "parse",
  "dump",
  "safeParse",
  "safeDump",
  "~standard",
  "__proto__",
]);

/** Standard Schema 族规范的扩展属性（如 StandardJSONSchemaV1 的 jsonSchema），不得覆盖核心协议成员 */
export type StandardExtension = Readonly<Record<string, unknown>>;

const reservedStandardKeys = new Set(["version", "vendor", "validate", "types"]);

/** 由执行内核与结构描述符构造冻结的标准 Codec */
export function createCodec<T, Encoded>(
  kernel: Kernel<T, Encoded>,
  descriptor: CodecDescriptor,
  standardExtension?: StandardExtension,
): CodecImpl & Codec<T, Encoded> {
  const codec = new CodecImpl(kernel as Kernel, descriptor, standardExtension);
  Object.freeze(codec);
  return codec as CodecImpl & Codec<T, Encoded>;
}

/**
 * 派生一个 `~standard` 合并了给定扩展属性的同构 Codec（保留全部方法、结构描述符与执行行为）
 *
 * @description 供 Standard Schema 族规范（如 StandardJSONSchemaV1）的适配包挂载能力；扩展只属于返回的实例，
 * 在其上继续派生（describe、brand、strict、链式方法、结构派生等）得到的新定义不继承扩展
 */
export function extendStandard<C extends StandardCodec, Extension extends object>(
  codec: C,
  extension: Extension,
): C & { readonly "~standard": C["~standard"] & Readonly<Extension> } {
  if (!isRegisteredCodec(codec)) {
    throw new TypeError("Codec.extendStandard requires a standard Modvia Codec instance");
  }
  if (!isPlainObject(extension)) {
    throw new TypeError("Codec.extendStandard requires a plain extension object");
  }
  for (const key of Object.keys(extension)) {
    if (reservedStandardKeys.has(key)) {
      throw new RangeError(
        `Codec.extendStandard cannot override the core "~standard.${key}" member`,
      );
    }
  }
  return (codec as unknown as CodecImpl)[rebuildWithStandard](
    Object.freeze({ ...extension }),
  ) as never;
}

/** 追加字面量哨兵：相邻内置 .or 按集合并集扁平合并，并保留外层已声明的说明 */
function extendWithLiterals(codec: CodecImpl, values: readonly LiteralValue[]): CodecImpl {
  const existingOr = orStates.get(codec);
  const base = existingOr !== undefined ? existingOr.base : codec;
  const literals = deduplicateLiterals(existingOr !== undefined ? existingOr.literals : [], values);
  const description = existingOr?.description;
  const next = createCodec(
    literalKernel(kernelOf(base as never), literals),
    compact({
      kind: "or" as const,
      base: base as never,
      literals,
      description,
    }),
  );
  orStates.set(next, { base, literals, description });
  return next;
}

function runThrowing(step: Step<unknown>, input: unknown): unknown {
  const collector = new IssueCollector();
  const output = step(input, collector);
  if (output === INVALID) {
    throw createTrustedValidationError(collector.frozenIssues());
  }
  return output;
}

function runSafe(step: Step<unknown>, input: unknown): SafeResult<unknown> {
  const collector = new IssueCollector();
  const output = step(input, collector);
  return output === INVALID
    ? Object.freeze({ ok: false, issues: collector.frozenIssues() })
    : Object.freeze({ ok: true, value: output });
}
