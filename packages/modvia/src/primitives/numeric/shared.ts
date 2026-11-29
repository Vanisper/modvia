import { createCodec, type CodecImpl } from "../../codec/core/codec.ts";
import { compact } from "../../codec/core/descriptor.ts";
import { builtinIssues, reportIssue, type BuiltinIssue } from "../../codec/core/issues.ts";
import { createFamily } from "../../codec/core/trait.ts";
import type { WithCodecTrait } from "../../codec/core/namespace.ts";
import type { CodecDescriptor, Failed, StatefulCodecContext } from "../../codec/core/types.ts";
import {
  checkOrderedBounds,
  intersectOrderedBounds,
  type OrderedBounds,
  type OrderedViolation,
} from "../../scalars/bounds/ordered.ts";

/** 有序数值编解码器通用的区间与正负号链式方法特征（多次调用按集合交集单调收紧） */
export type OrderedNumericTrait<N extends number | bigint> = {
  /** 限制闭区间最小下界（value >= min） */
  min(min: N): unknown;
  /** 限制闭区间最大上界（value <= max） */
  max(max: N): unknown;
  /** 限制开区间严格下界（value > bound） */
  gt(bound: N): unknown;
  /** 限制开区间严格上界（value < bound） */
  lt(bound: N): unknown;
  /** 要求严格正值（value > 0） */
  positive(): unknown;
  /** 要求非负值（value >= 0） */
  nonNegative(): unknown;
  /** 要求严格负值（value < 0） */
  negative(): unknown;
  /** 要求非正值（value <= 0） */
  nonPositive(): unknown;
};

/** 原生介质根实例专属的派生方法 */
export type OrderedNumericRoot<N extends number | bigint> = {
  /** 切换外部编码表示为十进制数值字符串（string ↔ N），保留全部已声明及后续追加的区间约束 */
  fromString(): OrderedNumericCodec<N, string>;
};

/** 有序数值双向编解码器：仅当 Encoded 与 N 完全一致的原生根实例才暴露 .fromString() */
export type OrderedNumericCodec<N extends number | bigint, Encoded = N> = [N] extends [Encoded]
  ? [Encoded] extends [N]
    ? WithCodecTrait<N, N, OrderedNumericTrait<N>, OrderedNumericRoot<N>>
    : WithCodecTrait<N, Encoded, OrderedNumericTrait<N>>
  : WithCodecTrait<N, Encoded, OrderedNumericTrait<N>>;

/** 有序数值领域：原生类型守卫、区间代数、十进制文本规则与对应目录问题工厂 */
export interface OrderedNumericDomain<N extends number | bigint> {
  readonly kind: "number" | "integer" | "bigint";
  readonly zero: N;
  readonly isNative: (value: unknown) => value is N;
  readonly assertBound: (value: N, label: string) => void;
  readonly validateBounds: (bounds: Readonly<OrderedBounds<N>>) => void;
  readonly parseText: (input: string) => N | null;
  readonly formatText: (value: N) => string;
  readonly issues: {
    readonly type: () => BuiltinIssue;
    readonly format: () => BuiltinIssue;
    readonly bound: (violation: OrderedViolation, limit: N) => BuiltinIssue;
  };
}

/** 构造有序数值族：原生介质双端归一 -0 → 0，链式区间按集合交集收紧 */
export function createOrderedNumericCodec<N extends number | bigint>(
  domain: OrderedNumericDomain<N>,
): OrderedNumericCodec<N> {
  const decimalText: CodecImpl = createCodec<N, string>(
    {
      decode(input, collector) {
        if (typeof input !== "string") return reportIssue(collector, builtinIssues.typeString());
        const parsed = domain.parseText(input);
        return parsed === null ? reportIssue(collector, domain.issues.format()) : parsed;
      },
      encode(input, collector) {
        return domain.isNative(input)
          ? domain.formatText(input)
          : reportIssue(collector, domain.issues.type());
      },
    },
    { kind: "numericString", numericKind: domain.kind },
  );

  function convertNative(
    input: unknown,
    context: StatefulCodecContext<OrderedBounds<N>>,
  ): N | Failed {
    if (!domain.isNative(input)) return context.issue(domain.issues.type());
    const normalized = typeof input === "number" && input === 0 ? (0 as N) : input;
    const bounds = context.state;
    const violation = checkOrderedBounds(normalized, bounds);
    if (violation === undefined) return normalized;
    const limit =
      violation === "min" || violation === "gt" ? bounds.lower!.value : bounds.upper!.value;
    return context.issue(domain.issues.bound(violation, limit));
  }

  return createFamily<OrderedBounds<N>>({
    state: {},
    validate: domain.validateBounds,
    sameType: true,
    decode: convertNative,
    encode: convertNative,
    descriptor: (bounds) => orderedDescriptor(domain.kind, bounds),
    methods: {
      min: (min: N) => {
        domain.assertBound(min, "min");
        return (prev) => intersectOrderedBounds(prev, { lower: { value: min, exclusive: false } });
      },
      max: (max: N) => {
        domain.assertBound(max, "max");
        return (prev) => intersectOrderedBounds(prev, { upper: { value: max, exclusive: false } });
      },
      gt: (bound: N) => {
        domain.assertBound(bound, "gt");
        return (prev) => intersectOrderedBounds(prev, { lower: { value: bound, exclusive: true } });
      },
      lt: (bound: N) => {
        domain.assertBound(bound, "lt");
        return (prev) => intersectOrderedBounds(prev, { upper: { value: bound, exclusive: true } });
      },
      positive: () => (prev) =>
        intersectOrderedBounds(prev, { lower: { value: domain.zero, exclusive: true } }),
      nonNegative: () => (prev) =>
        intersectOrderedBounds(prev, { lower: { value: domain.zero, exclusive: false } }),
      negative: () => (prev) =>
        intersectOrderedBounds(prev, { upper: { value: domain.zero, exclusive: true } }),
      nonPositive: () => (prev) =>
        intersectOrderedBounds(prev, { upper: { value: domain.zero, exclusive: false } }),
    },
    derive: {
      fromString: (self) => decimalText.pipe(self as never),
    },
  })() as unknown as OrderedNumericCodec<N>;
}

function orderedDescriptor<N extends number | bigint>(
  kind: OrderedNumericDomain<N>["kind"],
  { lower, upper }: Readonly<OrderedBounds<N>>,
): CodecDescriptor {
  return compact({
    kind,
    min: lower?.exclusive === false ? lower.value : undefined,
    exclusiveMin: lower?.exclusive === true ? lower.value : undefined,
    max: upper?.exclusive === false ? upper.value : undefined,
    exclusiveMax: upper?.exclusive === true ? upper.value : undefined,
  }) as CodecDescriptor;
}
