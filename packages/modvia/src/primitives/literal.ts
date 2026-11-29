import { createCodec } from "../codec/core/codec.ts";
import { freezeIssueParams } from "../codec/core/collector.ts";
import { assertLiterals } from "../codec/core/guards.ts";
import { builtinIssues, reportIssue } from "../codec/core/issues.ts";
import type { Codec } from "../codec/core/namespace.ts";
import type { LiteralValue } from "../codec/core/types.ts";
import { deduplicateLiterals } from "../shared/value.ts";

type NormalizeLiteralType<V> = V extends number ? (0 extends V ? (V extends 0 ? 0 : V) : V) : V;

/**
 * 精确匹配一个或多个有限原始标量字面量（-0 自动归一为 0）
 *
 * @description 仅接受 string、有限 number、boolean 或 null；拒绝空参数、undefined、NaN 与 ±Infinity
 */
export function literal<const Values extends readonly [LiteralValue, ...LiteralValue[]]>(
  ...allowedValues: Values
): Codec<NormalizeLiteralType<Values[number]>, NormalizeLiteralType<Values[number]>> {
  assertLiterals(allowedValues, "literal");
  const values = deduplicateLiterals([], allowedValues);
  const rawMismatch = builtinIssues.literalNoMatch(values);
  const mismatch = Object.freeze({
    code: rawMismatch.code,
    message: rawMismatch.message,
    params: freezeIssueParams(rawMismatch.params)!,
  });
  const step = (input: unknown, collector: Parameters<typeof reportIssue>[0]) => {
    const normalized = Object.is(input, -0) ? 0 : input;
    for (const candidate of values) {
      if (Object.is(normalized, candidate)) {
        return candidate as NormalizeLiteralType<Values[number]>;
      }
    }
    return reportIssue(collector, mismatch);
  };

  return createCodec(
    {
      sameType: true,
      decode: step,
      encode: step,
    },
    { kind: "literal", values },
  );
}
