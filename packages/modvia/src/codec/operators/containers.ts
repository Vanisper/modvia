import {
  assertNonNegativeSafeInt,
  intersectLengthBounds,
  validateLengthBounds,
  type LengthBounds,
} from "../../scalars/bounds/length.ts";
import { isPlainObject, writeOwnField } from "../../shared/object.ts";
import { defineCodec } from "../core/define.ts";
import { compact } from "../core/descriptor.ts";
import { assertValueCodec } from "../core/guards.ts";
import { builtinIssues, pushIssue } from "../core/issues.ts";
import { createFamily } from "../core/trait.ts";
import type { Codec, WithCodecTrait } from "../core/namespace.ts";
import type {
  DecodeContext,
  EncodeContext,
  Failed,
  InferEncoded,
  InferValue,
  StandardCodec,
} from "../core/types.ts";

/** 数组编解码器自有链式方法特征 */
type ArrayTrait = {
  /** 限制数组最少元素个数（非负安全整数，多次调用按区间交集收紧） */
  minLength(min: number): unknown;
  /** 限制数组最多元素个数（非负安全整数，多次调用按区间交集收紧） */
  maxLength(max: number): unknown;
  /** 限制数组固定元素个数（按区间交集收紧 minLength 与 maxLength） */
  length(exact: number): unknown;
  /** 要求非空数组（至少包含 1 个元素，等价于 .minLength(1)） */
  nonEmpty(): unknown;
};

/** 同构数组双向编解码器，支持元素数量上下界与非空约束链式派生 */
export type ArrayCodec<T, Encoded = T[]> = WithCodecTrait<T[], Encoded, ArrayTrait>;

export type RecordShape<Key extends string, Value> = string extends Key
  ? Record<string, Value>
  : Partial<Record<Key, Value>>;

export type TupleValues<Items extends readonly StandardCodec[]> = {
  -readonly [Index in keyof Items]: InferValue<Items[Index]>;
};

export type TupleEncoded<Items extends readonly StandardCodec[]> = {
  -readonly [Index in keyof Items]: InferEncoded<Items[Index]>;
};

/** 容器 handler 共用的子 Codec 运行能力（解码与编码两侧 context 的公共形态） */
type ChildRunner = Pick<DecodeContext, "fail" | "issue" | "failed"> & {
  run(child: StandardCodec<unknown, unknown>, input: unknown, at?: string | number): unknown;
};

interface ArrayState extends LengthBounds {
  readonly item: StandardCodec;
}

function convertArray(input: unknown, context: ChildRunner, state: ArrayState): unknown[] | Failed {
  if (!Array.isArray(input)) {
    return context.issue(builtinIssues.typeArray());
  }
  const { minLength, maxLength } = state;
  if (minLength !== undefined && input.length < minLength) {
    return context.issue(builtinIssues.arrayMinLength(minLength));
  }
  if (maxLength !== undefined && input.length > maxLength) {
    return context.issue(builtinIssues.arrayMaxLength(maxLength));
  }
  const output: unknown[] = [];
  for (let index = 0; index < input.length; index++) {
    const converted = context.run(state.item, input[index], index);
    if (!context.failed(converted)) output.push(converted);
  }
  return output;
}

const arrayFamily = createFamily<ArrayState>({
  state: {} as ArrayState,
  validate: validateLengthBounds,
  decode: (input, context: DecodeContext<ArrayState>) =>
    convertArray(input, context, context.state),
  encode: (input, context: EncodeContext<ArrayState>) =>
    convertArray(input, context, context.state),
  descriptor: (state) =>
    compact({
      kind: "array" as const,
      item: state.item,
      minLength: state.minLength,
      maxLength: state.maxLength,
    }),
  methods: {
    minLength: (min: number) => {
      const normalized = assertNonNegativeSafeInt(min, "minLength");
      return (prev) => intersectLengthBounds(prev, { minLength: normalized });
    },
    maxLength: (max: number) => {
      const normalized = assertNonNegativeSafeInt(max, "maxLength");
      return (prev) => intersectLengthBounds(prev, { maxLength: normalized });
    },
    length: (exact: number) => {
      const normalized = assertNonNegativeSafeInt(exact, "length");
      return (prev) =>
        intersectLengthBounds(prev, { minLength: normalized, maxLength: normalized });
    },
    nonEmpty: () => (prev) => intersectLengthBounds(prev, { minLength: 1 }),
  },
});

/**
 * 按元素规则双向编解码数组，元素校验错误保留下标路径，可通过 .minLength()、.maxLength()、.length()、.nonEmpty() 链式派生
 *
 * @description 仅接受标准值级 Codec；若数组作为对象字段需设别名或可选，请在 arrayOf 返回值上调用 .alias() 或 .optional()
 */
export function arrayOf<T, Encoded>(codec: StandardCodec<T, Encoded>): ArrayCodec<T, Encoded[]> {
  assertValueCodec(codec, "arrayOf");
  return arrayFamily({ item: codec }) as unknown as ArrayCodec<T, Encoded[]>;
}

/** 编解码动态字符串键字典，每个属性值按 valueCodec 转换 */
export function recordOf<Value, EncodedValue>(
  valueCodec: StandardCodec<Value, EncodedValue>,
): Codec<Record<string, Value>, Record<string, EncodedValue>>;
/** 编解码受限键名与属性值的动态字典 */
export function recordOf<Key extends string, EncodedKey extends string, Value, EncodedValue>(
  keyCodec: StandardCodec<Key, EncodedKey>,
  valueCodec: StandardCodec<Value, EncodedValue>,
): Codec<RecordShape<Key, Value>, RecordShape<EncodedKey, EncodedValue>>;
export function recordOf(
  first: StandardCodec<unknown, unknown>,
  second?: StandardCodec<unknown, unknown>,
): Codec<Record<string, unknown>, Record<string, unknown>> {
  const keyInput = second !== undefined ? first : undefined;
  const valueInput = second ?? first;
  if (keyInput !== undefined) assertValueCodec(keyInput, "recordOf");
  assertValueCodec(valueInput, "recordOf");

  const keyCodec = keyInput as StandardCodec<string, string> | undefined;
  const valueCodec: StandardCodec = valueInput;

  const convert = (input: unknown, context: ChildRunner): Record<string, unknown> | Failed => {
    if (!isPlainObject(input)) {
      return context.issue(builtinIssues.typeObject());
    }
    const output: Record<string, unknown> = {};
    const seenKeys = new Set<string>();
    for (const rawKey of Object.keys(input)) {
      const key = keyCodec === undefined ? rawKey : context.run(keyCodec, rawKey, rawKey);
      const value = context.run(valueCodec, input[rawKey], rawKey);
      if (context.failed(key)) continue;
      if (typeof key !== "string") {
        throw new TypeError("recordOf keyCodec must produce string keys");
      }
      if (seenKeys.has(key)) {
        pushIssue(context, builtinIssues.recordDuplicateKey(key), [rawKey]);
        continue;
      }
      seenKeys.add(key);
      if (context.failed(value)) continue;
      writeOwnField(output, key, value);
    }
    return output;
  };

  return defineCodec<Record<string, unknown>, Record<string, unknown>>({
    decode: convert,
    encode: convert,
    descriptor: compact({ kind: "record" as const, key: keyCodec, value: valueCodec }),
  });
}

/** 按固定长度与各位置 Codec 双向编解码异构元组 */
export function tupleOf<const Items extends readonly StandardCodec[]>(
  ...items: Items
): Codec<TupleValues<Items>, TupleEncoded<Items>> {
  for (const item of items) {
    assertValueCodec(item, "tupleOf");
  }
  const frozenItems: readonly StandardCodec[] = Object.freeze([...items]);

  const convert = (input: unknown, context: ChildRunner): unknown[] | Failed => {
    if (!Array.isArray(input)) {
      return context.issue(builtinIssues.typeArray());
    }
    if (input.length !== frozenItems.length) {
      return context.issue(builtinIssues.tupleLength(frozenItems.length, input.length));
    }
    const output: unknown[] = [];
    for (let index = 0; index < frozenItems.length; index++) {
      output.push(context.run(frozenItems[index]!, input[index], index));
    }
    return output;
  };

  return defineCodec({
    decode: convert,
    encode: convert,
    descriptor: { kind: "tuple", items: frozenItems },
  }) as unknown as Codec<TupleValues<Items>, TupleEncoded<Items>>;
}
