import { INVALID, type Invalid, type IssueCollector } from "./collector.ts";
import { runCheckRule, type PathMapper } from "./context.ts";
import { validateDomainValue, type Kernel } from "./internals.ts";
import { builtinIssues, reportIssue } from "./issues.ts";
import type { CodecContext, IssueCode, IssueParams, LiteralValue } from "./types.ts";

/** 执行内核代数：所有组合都只操作成对的步骤函数，不感知 Codec 实例与方法面 */

/** 双向管道：解码 first → second，编码 second → first（同类型上游发生规范化改写时复验下游，守住闭合律） */
export function pipeKernel<Mid, Encoded, Out>(
  first: Kernel<Mid, Encoded>,
  second: Kernel<Out, Mid>,
): Kernel<Out, Encoded> {
  const sameType = first.sameType === true && second.sameType === true;
  return {
    sameType,
    decode(input, collector) {
      const mid = first.decode(input, collector);
      return mid === INVALID ? INVALID : second.decode(mid, collector);
    },
    encode(input, collector) {
      const mid = second.encode(input, collector);
      if (mid === INVALID) return INVALID;
      const out = first.encode(mid, collector);
      if (out === INVALID) return INVALID;
      if (first.sameType === true && !Object.is(out, mid)) {
        const rechecked = second.encode(out, collector);
        if (rechecked === INVALID) return INVALID;
        return Object.is(rechecked, out) ? out : first.encode(rechecked, collector);
      }
      return out;
    },
  };
}

type DomainStep =
  | {
      readonly kind: "normalize";
      readonly fn: (value: unknown) => unknown;
    }
  | {
      readonly kind: "refine";
      readonly predicate: (value: unknown) => boolean;
      readonly code: IssueCode;
      readonly message: string;
      readonly params: IssueParams | undefined;
    }
  | {
      readonly kind: "check";
      readonly rule: (value: unknown, context: CodecContext) => void;
      readonly decodePathMapper: (value: unknown) => PathMapper | undefined;
    };

interface RefinedChain {
  readonly base: Kernel;
  readonly steps: readonly DomainStep[];
}

const refinedChains = new WeakMap<Kernel, RefinedChain>();

function executeDomainSteps(
  rootBase: Kernel,
  initial: unknown,
  steps: readonly DomainStep[],
  collector: IssueCollector,
  isDecode: boolean,
):
  | { readonly ok: true; readonly value: unknown; readonly mutated: boolean }
  | { readonly ok: false } {
  let current = initial;
  let mutated = false;
  for (const step of steps) {
    if (step.kind === "normalize") {
      const next = step.fn(current);
      if (!Object.is(next, current)) {
        // normalize 改写领域值后立即通过基础内核复验并再次归一（例如拦截裁剪后低于 minLength 的值或将 -0 归一为 0）
        const canonicalNext = validateDomainValue(rootBase, next, collector);
        if (canonicalNext === INVALID) return { ok: false };
        current = canonicalNext;
        mutated = true;
      }
    } else if (step.kind === "refine") {
      if (!step.predicate(current)) {
        collector.add(step.code, step.message, step.params);
        return { ok: false };
      }
    } else {
      const currentSnapshot = current;
      const failed = runCheckRule(
        collector,
        currentSnapshot,
        step.rule,
        isDecode ? () => step.decodePathMapper(currentSnapshot) : undefined,
      );
      if (failed) return { ok: false };
    }
  }
  return { ok: true, value: current, mutated };
}

function appendDomainStep<T, Encoded>(
  base: Kernel<T, Encoded>,
  step: DomainStep,
): Kernel<T, Encoded> {
  const existing = refinedChains.get(base as Kernel);
  const rootBase = existing !== undefined ? existing.base : (base as Kernel);
  const steps =
    existing !== undefined ? Object.freeze([...existing.steps, step]) : Object.freeze([step]);

  const kernel: Kernel<T, Encoded> = {
    sameType: rootBase.sameType,
    decode(input, collector) {
      const baseValue = rootBase.decode(input, collector);
      if (baseValue === INVALID) return INVALID;
      const outcome = executeDomainSteps(rootBase, baseValue, steps, collector, true);
      return outcome.ok ? (outcome.value as T) : INVALID;
    },
    encode(input, collector) {
      const initialEncoded = rootBase.encode(input, collector);
      if (initialEncoded === INVALID) return INVALID;
      const baseDomain = rootBase.sameType
        ? initialEncoded
        : rootBase.decode(initialEncoded, collector);
      if (baseDomain === INVALID) return INVALID;
      const outcome = executeDomainSteps(rootBase, baseDomain, steps, collector, false);
      if (!outcome.ok) return INVALID;
      if (!outcome.mutated) return initialEncoded as Encoded;
      return rootBase.encode(outcome.value, collector) as Encoded | Invalid;
    },
    canonicalize(input, collector) {
      const baseDomain = validateDomainValue(rootBase, input, collector);
      if (baseDomain === INVALID) return INVALID;
      const outcome = executeDomainSteps(rootBase, baseDomain, steps, collector, false);
      return outcome.ok ? (outcome.value as T) : INVALID;
    },
  };

  refinedChains.set(kernel as Kernel, { base: rootBase, steps });
  return kernel;
}

/** 对称谓词精化：在规范态领域值上双向校验谓词 */
export function refineKernel<T, Encoded>(
  base: Kernel<T, Encoded>,
  predicate: (value: T) => boolean,
  code: IssueCode,
  message: string,
  params?: IssueParams,
): Kernel<T, Encoded> {
  return appendDomainStep(base, {
    kind: "refine",
    predicate: predicate as (value: unknown) => boolean,
    code,
    message,
    params,
  });
}

/** 对称过程式检查：在规范态领域值上执行规则，解码侧路径按需递归翻译为外部键名 */
export function checkKernel<T, Encoded>(
  base: Kernel<T, Encoded>,
  rule: (value: T, context: CodecContext) => void,
  decodePathMapper: (value: unknown) => PathMapper | undefined,
): Kernel<T, Encoded> {
  return appendDomainStep(base, {
    kind: "check",
    rule: rule as (value: unknown, context: CodecContext) => void,
    decodePathMapper,
  });
}

/** 同类型幂等规范化：解码后与编码守卫前按同一顺序规范化，确保编码单步归一律与闭环律 */
export function normalizeKernel<T, Encoded>(
  base: Kernel<T, Encoded>,
  normalize: (value: T) => T,
): Kernel<T, Encoded> {
  return appendDomainStep(base, {
    kind: "normalize",
    fn: normalize as (value: unknown) => unknown,
  });
}

/** 字面量哨兵优先：两端均先归一 -0 → 0 后按 Object.is 匹配字面量，未命中再交由内层 */
export function literalKernel<T, Encoded, Literal extends LiteralValue>(
  base: Kernel<T, Encoded>,
  literals: readonly Literal[],
): Kernel<T | Literal, Encoded | Literal> {
  const matchOr =
    <Out>(fallback: Kernel<T, Encoded>["decode" | "encode"]) =>
    (input: unknown, collector: Parameters<typeof fallback>[1]) => {
      const normalized = Object.is(input, -0) ? 0 : input;
      for (const literal of literals) {
        if (Object.is(normalized, literal)) return literal;
      }
      return fallback(input, collector) as Out;
    };
  return {
    sameType: base.sameType,
    decode: matchOr<T>(base.decode),
    encode: matchOr<Encoded>(base.encode),
    canonicalize(input, collector) {
      const normalized = Object.is(input, -0) ? 0 : input;
      for (const literal of literals) {
        if (Object.is(normalized, literal)) return literal;
      }
      return validateDomainValue(base, input, collector);
    },
  };
}

/** 惰性内核：首次执行时解析目标内核并缓存，用于自引用递归结构 */
export function lazyKernel<T, Encoded>(resolve: () => Kernel<T, Encoded>): Kernel<T, Encoded> {
  let target: Kernel<T, Encoded> | undefined;
  const ensure = (): Kernel<T, Encoded> => (target ??= resolve());
  return {
    decode: (input, collector) => ensure().decode(input, collector),
    encode: (input, collector) => ensure().encode(input, collector),
    canonicalize: (input, collector) => validateDomainValue(ensure(), input, collector),
  };
}

/** 顺序联合：按声明顺序试探分支，首个成功分支胜出并回滚前序试探记录，全部失败报 union.no_match */
export function unionKernel<T, Encoded>(
  branches: readonly Kernel<T, Encoded>[],
): Kernel<T, Encoded> {
  const firstMatch =
    (side: "decode" | "encode") => (input: unknown, collector: Parameters<Kernel["decode"]>[1]) => {
      const mark = collector.mark();
      for (const branch of branches) {
        const output = branch[side](input, collector);
        collector.restore(mark);
        if (output !== INVALID) return output;
      }
      return reportIssue(collector, builtinIssues.unionNoMatch());
    };
  return {
    decode: firstMatch("decode") as Kernel<T, Encoded>["decode"],
    encode: firstMatch("encode") as Kernel<T, Encoded>["encode"],
    canonicalize(input, collector) {
      const mark = collector.mark();
      for (const branch of branches) {
        const output = validateDomainValue(branch, input, collector);
        collector.restore(mark);
        if (output !== INVALID) return output;
      }
      return reportIssue(collector, builtinIssues.unionNoMatch());
    },
  };
}
