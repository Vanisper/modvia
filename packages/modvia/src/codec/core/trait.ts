import { cloneAndDeepFreeze, isPlainObject } from "../../shared/object.ts";
import {
  CodecImpl,
  createCodec,
  prependUpstream,
  rebuildWithDescription,
  rebuildWithStandard,
  reservedCodecKeys,
  stripStandard,
  type StandardExtension,
} from "./codec.ts";
import { handlerKernel } from "./context.ts";
import { descriptorOf, kernelOf } from "./internals.ts";
import { pipeKernel } from "./kernel.ts";
import type { CodecDescriptor, DecodeContext, EncodeContext, StatePatch } from "./types.ts";

type PatchBuilder<S extends object> = (...args: never[]) => StatePatch<S>;
type Derivation = (self: CodecImpl) => CodecImpl;

/** 带自有链式方法的 Codec 族定义：状态补丁方法保持 T 与 Encoded 不变，派生方法仅存在于根实例 */
export interface FamilyDefinition<S extends object> {
  readonly state: S;
  readonly validate?: ((state: Readonly<S>) => void) | undefined;
  readonly decode: (input: unknown, context: DecodeContext<S>) => unknown;
  readonly encode: (input: unknown, context: EncodeContext<S>) => unknown;
  readonly sameType?: boolean | undefined;
  readonly descriptor?: CodecDescriptor | ((state: Readonly<S>) => CodecDescriptor) | undefined;
  /** 用户自定义 Codec.define 标记：启用 state 与 descriptor 深拷贝冻结与结构校验 */
  readonly sanitizeDescriptor?: boolean | undefined;
  readonly methods?: Readonly<Record<string, PatchBuilder<S>>> | undefined;
  /** 内部派生栏：返回另一个 Codec 的根实例专属方法（如 .fromString()），不进入公开 Codec.define */
  readonly derive?: Readonly<Record<string, Derivation>> | undefined;
}

/** 族原型方法调用的状态补丁钩子（模块私有符号，避免与自定义方法名冲突） */
const applyPatch = Symbol("modvia.applyPatch");

/** 单层上游管道包装帧（由外向内排列：layers[0] 为最外层 pipe） */
interface UpstreamLayer {
  readonly first: CodecImpl;
  readonly description?: string | undefined;
}

/** 族实例的完整不可变状态：with(patch) 即合并后重新实例化 */
interface TraitSpec<S extends object> {
  readonly state: Readonly<S>;
  /** 由外向内的上游管道帧栈（为空或未定义时表示无上游根实例） */
  readonly layers?: readonly UpstreamLayer[] | undefined;
  /** 挂在最内层核心节点上的说明（无上游时即自身外层说明） */
  readonly leafDescription?: string | undefined;
  /** Standard Schema 扩展属性：只属于当前实例，任何派生都不继承 */
  readonly standard?: StandardExtension | undefined;
}

interface FamilyRuntime<S extends object> {
  readonly definition: FamilyDefinition<S>;
  /** 按冻结状态记忆的无上游、无说明核心实例 */
  core(state: Readonly<S>): TraitCodec<S>;
  instantiate(spec: TraitSpec<S>): TraitCodec<S>;
}

/**
 * 带自有链式方法的 Codec 族基类
 *
 * @description 实例 = 可选多层上游栈 ∘ 由状态决定的核心内核；补丁方法、describe 与上游接入均只改写 spec 并重新实例化
 */
export class TraitCodec<S extends object> extends CodecImpl {
  readonly #runtime: FamilyRuntime<S>;
  readonly #spec: TraitSpec<S>;

  constructor(runtime: FamilyRuntime<S>, spec: TraitSpec<S>) {
    const layers = spec.layers;
    if (layers === undefined || layers.length === 0) {
      const { definition } = runtime;
      const coreKernel = handlerKernel(
        definition.decode,
        definition.encode,
        spec.state,
        definition.sameType,
      );
      const coreDescriptor = resolveDescriptor(
        definition.descriptor,
        spec.state,
        definition.sanitizeDescriptor === true,
      );
      super(coreKernel, withDescription(coreDescriptor, spec.leafDescription), spec.standard);
    } else {
      const baseCore = runtime.core(spec.state);
      let inner: CodecImpl =
        spec.leafDescription !== undefined ? baseCore.describe(spec.leafDescription) : baseCore;
      // 从最内层（layers 尾部）向外逐层复合，保留中间每层 pipe 的独立 description
      for (let i = layers.length - 1; i >= 1; i--) {
        const layer = layers[i]!;
        inner = createCodec(pipeKernel(kernelOf(layer.first as never), kernelOf(inner as never)), {
          kind: "pipe",
          first: layer.first as never,
          second: inner as never,
          ...(layer.description !== undefined ? { description: layer.description } : {}),
        });
      }
      const outer = layers[0]!;
      super(
        pipeKernel(kernelOf(outer.first as never), kernelOf(inner as never)),
        {
          kind: "pipe",
          first: outer.first as never,
          second: inner as never,
          ...(outer.description !== undefined ? { description: outer.description } : {}),
        },
        spec.standard,
      );
    }
    this.#runtime = runtime;
    this.#spec = spec;
  }

  /** 以状态补丁派生同族实例（保留全部上游层与各级说明） */
  [applyPatch](patch: StatePatch<S>, methodName: string): TraitCodec<S> {
    const resolved = typeof patch === "function" ? patch(this.#spec.state) : patch;
    if (!isPlainObject(resolved)) {
      throw new TypeError(
        `Codec method "${methodName}" must return a plain state patch object or (prev) => patch function`,
      );
    }
    return this.#runtime.instantiate({
      ...this.#derivable(),
      state: freezeState({ ...this.#spec.state, ...resolved }, this.#runtime.definition),
    });
  }

  override [rebuildWithDescription](description: string): TraitCodec<S> {
    const base = this.#derivable();
    const layers = base.layers;
    if (layers === undefined || layers.length === 0) {
      return this.#runtime.instantiate({ ...base, leafDescription: description });
    }
    const updatedLayers: readonly UpstreamLayer[] = Object.freeze([
      { ...layers[0]!, description },
      ...layers.slice(1),
    ]);
    return this.#runtime.instantiate({ ...base, layers: updatedLayers });
  }

  override [rebuildWithStandard](standard: StandardExtension): TraitCodec<S> {
    return this.#runtime.instantiate({
      ...this.#spec,
      standard: Object.freeze({ ...this.#spec.standard, ...standard }),
    });
  }

  override [stripStandard](): TraitCodec<S> {
    return this.#runtime.instantiate(this.#derivable());
  }

  /** 派生新定义时沿用的 spec：Standard Schema 扩展只属于当前实例，不随派生传播 */
  #derivable(): TraitSpec<S> {
    const { standard: _instanceOnly, ...spec } = this.#spec;
    return spec;
  }

  override [prependUpstream](upstream: CodecImpl): TraitCodec<S> {
    const existingLayers = this.#spec.layers;
    if (existingLayers === undefined || existingLayers.length === 0) {
      return this.#runtime.instantiate({
        state: this.#spec.state,
        layers: Object.freeze([{ first: upstream }]),
        leafDescription: this.#spec.leafDescription,
      });
    }
    const top = existingLayers[0]!;
    if (top.description === undefined) {
      return this.#runtime.instantiate({
        state: this.#spec.state,
        layers: Object.freeze([
          { first: upstream.pipe(top.first as never) },
          ...existingLayers.slice(1),
        ]),
        leafDescription: this.#spec.leafDescription,
      });
    }
    return this.#runtime.instantiate({
      state: this.#spec.state,
      layers: Object.freeze([{ first: upstream }, ...existingLayers]),
      leafDescription: this.#spec.leafDescription,
    });
  }
}

/**
 * 创建 Codec 族：补丁方法装在族原型上，派生方法装在根原型上（仅无上游的实例使用根原型）
 *
 * @returns 以给定初始状态（缺省为定义中的 state）构造族根实例的工厂
 */
export function createFamily<S extends object>(
  definition: FamilyDefinition<S>,
): (state?: S) => TraitCodec<S> {
  if (
    definition.methods !== undefined &&
    Object.getOwnPropertySymbols(definition.methods).length > 0
  ) {
    throw new TypeError("Codec methods cannot define symbol keys");
  }
  const methods = Object.entries(definition.methods ?? {});
  const derivations = Object.entries(definition.derive ?? {});
  for (const [name, member] of [...methods, ...derivations]) {
    if (reservedCodecKeys.has(name) || name === "constructor") {
      throw new RangeError(
        `Cannot define custom codec method "${name}" because it conflicts with a reserved Codec member`,
      );
    }
    if (typeof member !== "function") {
      throw new TypeError(`Codec method "${name}" must be a function`);
    }
  }

  class FamilyCodec extends TraitCodec<S> {}
  for (const [name, builder] of methods) {
    Object.defineProperty(FamilyCodec.prototype, name, {
      value(this: TraitCodec<S>, ...args: never[]) {
        if (!(this instanceof FamilyCodec)) {
          throw new TypeError(`Codec method "${name}" must be called on a matching Codec instance`);
        }
        return this[applyPatch](builder(...args), name);
      },
    });
  }
  Object.freeze(FamilyCodec.prototype);

  let RootCodec: typeof FamilyCodec = FamilyCodec;
  if (derivations.length > 0) {
    RootCodec = class RootFamilyCodec extends FamilyCodec {};
    for (const [name, derive] of derivations) {
      Object.defineProperty(RootCodec.prototype, name, {
        value(this: TraitCodec<S>) {
          if (!(this instanceof RootCodec)) {
            throw new TypeError(`Cannot invoke "${name}" on a codec with an upstream pipe`);
          }
          const bareSelf = runtime.core(coreStateOf(this));
          return inheritDescription(this, derive(bareSelf));
        },
      });
    }
    Object.freeze(RootCodec.prototype);
  }

  const cores = new WeakMap<object, TraitCodec<S>>();
  const instanceStates = new WeakMap<TraitCodec<S>, Readonly<S>>();
  function coreStateOf(instance: TraitCodec<S>): Readonly<S> {
    return instanceStates.get(instance)!;
  }

  const runtime: FamilyRuntime<S> = {
    definition,
    core(state) {
      let core = cores.get(state);
      if (core === undefined) {
        core = runtime.instantiate({ state });
        cores.set(state, core);
      }
      return core;
    },
    instantiate(spec) {
      const hasUpstream = spec.layers !== undefined && spec.layers.length > 0;
      const Ctor = hasUpstream ? FamilyCodec : RootCodec;
      const instance = new Ctor(runtime, spec);
      instanceStates.set(instance, spec.state);
      Object.freeze(instance);
      return instance;
    },
  };

  return (state = definition.state) =>
    runtime.instantiate({ state: freezeState(state, definition) });
}

/** 校验并冻结新状态：要求普通对象（公开 Codec.define 额外递归深冻结嵌套纯对象/数组），执行状态守卫 */
function freezeState<S extends object>(state: S, definition: FamilyDefinition<S>): Readonly<S> {
  if (!isPlainObject(state)) {
    throw new TypeError("Codec state must be a plain object");
  }
  const frozen = definition.sanitizeDescriptor
    ? cloneAndDeepFreeze({ ...state })
    : Object.freeze({ ...state });
  definition.validate?.(frozen);
  return frozen;
}

export function validateUserDescriptor(descriptor: unknown): CodecDescriptor {
  if (
    !isPlainObject(descriptor) ||
    typeof (descriptor as { readonly kind?: unknown }).kind !== "string"
  ) {
    throw new TypeError(
      "Codec descriptor must be a plain CodecDescriptor object with a kind string",
    );
  }
  return cloneAndDeepFreeze(descriptor as unknown as CodecDescriptor);
}

function resolveDescriptor<S extends object>(
  descriptor: FamilyDefinition<S>["descriptor"],
  state: Readonly<S>,
  sanitize: boolean,
): CodecDescriptor {
  if (descriptor === undefined) return { kind: "custom" };
  const resolved = typeof descriptor === "function" ? descriptor(state) : descriptor;
  return sanitize ? validateUserDescriptor(resolved) : resolved;
}

function withDescription(
  descriptor: CodecDescriptor,
  description: string | undefined,
): CodecDescriptor {
  return description === undefined ? descriptor : { ...descriptor, description };
}

/** 派生结果继承调用者的外层说明（结果自身已声明说明时以结果为准） */
function inheritDescription(self: CodecImpl, derived: CodecImpl): CodecImpl {
  const inherited = descriptorOf(self).description;
  if (inherited === undefined || descriptorOf(derived).description !== undefined) return derived;
  return derived.describe(inherited);
}
