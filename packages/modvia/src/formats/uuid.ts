import { createCodec } from "../codec/core/codec.ts";
import { builtinIssues, reportIssue } from "../codec/core/issues.ts";
import type { Codec } from "../codec/core/namespace.ts";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const step = (input: unknown, collector: Parameters<typeof reportIssue>[0]) => {
  if (typeof input !== "string") {
    return reportIssue(collector, builtinIssues.typeString());
  }
  if (!uuidPattern.test(input)) {
    return reportIssue(collector, builtinIssues.formatUuid());
  }
  return input.toLowerCase();
};

const defaultUuidCodec: Codec<string, string> = createCodec<string, string>(
  {
    sameType: true,
    decode: step,
    encode: step,
  },
  { kind: "string", format: "uuid" },
);

/**
 * 标准 UUID（RFC 9562 / 4122）双向编解码器
 *
 * @description 解码与编码两端均归一为全小写十六进制形态，满足三段式往返收敛律
 */
export function uuid(): Codec<string, string> {
  return defaultUuidCodec;
}
