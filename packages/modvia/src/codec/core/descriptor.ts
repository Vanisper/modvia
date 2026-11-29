import { deduplicateLiterals } from "../../shared/value.ts";
import { INVALID, IssueCollector } from "./collector.ts";
import type { PathMapper } from "./context.ts";
import { isFieldInstance } from "./field.ts";
import { descriptorOf, isRegisteredCodec, kernelOf } from "./internals.ts";
import type {
  CodecDescriptor,
  CodecOrField,
  CodecRefinement,
  LiteralValue,
  PathSegment,
  StandardCodec,
} from "./types.ts";

type Defined<T> = { [K in keyof T]: Exclude<T[K], undefined> };

export interface RefinedDescriptorState {
  readonly inner: StandardCodec;
  readonly refinements: readonly CodecRefinement[];
  readonly description?: string | undefined;
}

/** 内部创建的精化节点注册表，避免将用户自定义 descriptor: { kind: "refined" } 误解包合并 */
const refinedStates = new WeakMap<object, RefinedDescriptorState>();

export function getRefinedState(codec: object): RefinedDescriptorState | undefined {
  return refinedStates.get(codec);
}

export function setRefinedState(codec: object, state: RefinedDescriptorState): void {
  refinedStates.set(codec, state);
}

/** 剔除值为 undefined 的键：描述符只保留真实存在的结构信息 */
export function compact<T extends object>(value: T): Defined<T> {
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) output[key] = entry;
  }
  return output as Defined<T>;
}

/** 读取任意标准 Codec 或 Field 的只读结构描述符（Field 自动叠加槽位级 description） */
export function inspectCodec(value: CodecOrField): CodecDescriptor {
  if (isFieldInstance(value)) {
    const inner = descriptorOf(value.codec);
    return value.description !== undefined
      ? Object.freeze({ ...inner, description: value.description })
      : inner;
  }
  if (!isRegisteredCodec(value)) {
    throw new TypeError("Codec.inspect requires a standard Modvia Codec or Field instance");
  }
  return descriptorOf(value);
}

/** 构造精化节点描述符：仅扁平合并内置创建的相邻精化层，保留外层已声明的说明 */
export function buildRefinedDescriptor(
  base: StandardCodec,
  refinement: CodecRefinement,
): { readonly descriptor: CodecDescriptor; readonly state: RefinedDescriptorState } {
  const existing = refinedStates.get(base);
  const frozenRefinement = Object.freeze(refinement);
  if (existing !== undefined) {
    const state: RefinedDescriptorState = {
      inner: existing.inner,
      refinements: Object.freeze([...existing.refinements, frozenRefinement]),
      description: existing.description,
    };
    return {
      descriptor: compact({
        kind: "refined" as const,
        inner: state.inner,
        refinements: state.refinements,
        description: state.description,
      }),
      state,
    };
  }
  const state: RefinedDescriptorState = {
    inner: base,
    refinements: Object.freeze([frozenRefinement]),
  };
  return {
    descriptor: {
      kind: "refined",
      inner: state.inner,
      refinements: state.refinements,
    },
    state,
  };
}

/**
 * 从描述符推导静态字面量集合（供 Model.union 判别分发）
 *
 * @description literal 直接给出取值；or 为内层静态字面量与哨兵的并集；精化节点可能拒绝其中部分取值，因此不再视为静态
 */
export function staticLiterals(codec: object): readonly LiteralValue[] | undefined {
  const descriptor = descriptorOf(codec);
  switch (descriptor.kind) {
    case "literal":
      return descriptor.values;
    case "or": {
      const inner = staticLiterals(descriptor.base);
      return inner === undefined ? undefined : deduplicateLiterals(descriptor.literals, inner);
    }
    default:
      return undefined;
  }
}

/**
 * 从描述符与当前解码出的业务值推导多段外部路径翻译器（声明字段路径 → 外部 DTO 路径）
 *
 * @description 支持嵌套 model、taggedUnion、array、tuple、record、or、refined、lazy 及模型间 pipe；
 * 遇到非结构透明的自定义跨形态 pipe 下游时立即停止，不跨边界泄漏上游字段映射
 */
export function pathMapperOf(codec: object, value: unknown): PathMapper | undefined {
  if (!hasStructuralMapping(codec, new Set())) return undefined;
  return (path) => translateDecodePath(codec, path, value);
}

function hasStructuralMapping(codec: object, visited: Set<object>): boolean {
  if (visited.has(codec)) return false;
  visited.add(codec);
  const descriptor = descriptorOf(codec);
  switch (descriptor.kind) {
    case "model":
    case "taggedUnion":
      return true;
    case "array":
      return hasStructuralMapping(descriptor.item, visited);
    case "tuple":
      return descriptor.items.some((item) => hasStructuralMapping(item, visited));
    case "record":
      return hasStructuralMapping(descriptor.value, visited);
    case "or":
      return hasStructuralMapping(descriptor.base, visited);
    case "refined":
      return hasStructuralMapping(descriptor.inner, visited);
    case "lazy":
      return hasStructuralMapping(descriptor.resolve(), visited);
    case "pipe": {
      if (!canTranslatePipeSecond(descriptor.second, new Set())) return false;
      const secondMaps = hasStructuralMapping(descriptor.second, visited);
      const firstMaps = hasStructuralMapping(descriptor.first, visited);
      return secondMaps || firstMaps;
    }
    default:
      return false;
  }
}

function canTranslatePipeSecond(codec: object, visited: Set<object>): boolean {
  if (visited.has(codec)) return true;
  visited.add(codec);
  const descriptor = descriptorOf(codec);
  switch (descriptor.kind) {
    case "model":
    case "taggedUnion":
      return true;
    case "array":
      return canTranslatePipeSecond(descriptor.item, visited);
    case "tuple":
      return descriptor.items.every((item) => canTranslatePipeSecond(item, visited));
    case "record":
      return (
        canTranslatePipeSecond(descriptor.value, visited) &&
        (descriptor.key === undefined || canTranslatePipeSecond(descriptor.key, visited))
      );
    case "or":
      return canTranslatePipeSecond(descriptor.base, visited);
    case "refined":
      return canTranslatePipeSecond(descriptor.inner, visited);
    case "lazy":
      return canTranslatePipeSecond(descriptor.resolve(), visited);
    case "pipe":
      return canTranslatePipeSecond(descriptor.second, visited);
    default:
      return false;
  }
}

function tryEncodeForPath(codec: StandardCodec, value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    const encoded = kernelOf(codec).encode(value, new IssueCollector());
    return encoded === INVALID ? undefined : encoded;
  } catch {
    return undefined;
  }
}

function translateDecodePath(
  codec: object,
  path: readonly PathSegment[],
  value: unknown,
): readonly PathSegment[] {
  if (path.length === 0) return path;
  const descriptor = descriptorOf(codec);
  switch (descriptor.kind) {
    case "model": {
      const head = path[0]!;
      if (typeof head !== "string" || !Object.hasOwn(descriptor.fields, head)) return path;
      const entry = descriptor.fields[head]!;
      const externalKey =
        isFieldInstance(entry) && entry.source !== undefined ? entry.source : head;
      if (path.length === 1) {
        return externalKey === head ? path : [externalKey];
      }
      const childCodec = isFieldInstance(entry) ? entry.codec : entry;
      const childValue = readPropertySafely(value, head);
      const rest = translateDecodePath(childCodec, path.slice(1), childValue);
      return [externalKey, ...rest];
    }
    case "taggedUnion": {
      const branch = selectUnionBranch(descriptor.discriminator, descriptor.branches, value);
      if (branch !== undefined) {
        return translateDecodePath(branch, path, value);
      }
      if (path[0] === descriptor.discriminator) {
        return [descriptor.externalKey, ...path.slice(1)];
      }
      return path;
    }
    case "array": {
      const head = path[0]!;
      if (typeof head !== "number" || path.length === 1) return path;
      const childValue = Array.isArray(value) ? value[head] : undefined;
      return [head, ...translateDecodePath(descriptor.item, path.slice(1), childValue)];
    }
    case "tuple": {
      const head = path[0]!;
      if (
        typeof head !== "number" ||
        head < 0 ||
        head >= descriptor.items.length ||
        path.length === 1
      ) {
        return path;
      }
      const childValue = Array.isArray(value) ? value[head] : undefined;
      return [head, ...translateDecodePath(descriptor.items[head]!, path.slice(1), childValue)];
    }
    case "record": {
      const head = path[0]!;
      if (typeof head !== "string" || path.length === 1) return path;
      const childValue = readPropertySafely(value, head);
      return [head, ...translateDecodePath(descriptor.value, path.slice(1), childValue)];
    }
    case "or": {
      const normalized = Object.is(value, -0) ? 0 : value;
      if (descriptor.literals.some((lit) => Object.is(normalized, lit))) return path;
      return translateDecodePath(descriptor.base, path, value);
    }
    case "refined":
      return translateDecodePath(descriptor.inner, path, value);
    case "lazy":
      return translateDecodePath(descriptor.resolve(), path, value);
    case "pipe": {
      if (!canTranslatePipeSecond(descriptor.second, new Set())) return path;
      const midPath = translateDecodePath(descriptor.second, path, value);
      const midValue = tryEncodeForPath(descriptor.second, value);
      return translateDecodePath(descriptor.first, midPath, midValue);
    }
    default:
      return path;
  }
}

function selectUnionBranch(
  discriminator: string,
  branches: readonly StandardCodec[],
  value: unknown,
): StandardCodec | undefined {
  const tag = readPropertySafely(value, discriminator);
  if (tag === undefined) return undefined;
  const normalizedTag = Object.is(tag, -0) ? 0 : tag;
  for (const branch of branches) {
    const branchDesc = descriptorOf(branch);
    if (branchDesc.kind !== "model" || !Object.hasOwn(branchDesc.fields, discriminator)) continue;
    const discEntry = branchDesc.fields[discriminator]!;
    const discCodec = isFieldInstance(discEntry) ? discEntry.codec : discEntry;
    const tags = staticLiterals(discCodec);
    if (tags?.some((candidate) => Object.is(candidate, normalizedTag))) {
      return branch;
    }
  }
  return undefined;
}

function readPropertySafely(target: unknown, key: string): unknown {
  if (typeof target !== "object" || target === null) return undefined;
  try {
    return (target as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}
