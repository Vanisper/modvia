import { createCodec } from "../codec/core/codec.ts";
import type { Codec } from "../codec/core/namespace.ts";

const defaultUnknownCodec: Codec<unknown, unknown> = createCodec<unknown, unknown>(
  {
    sameType: true,
    decode: (input) => input,
    encode: (input) => input,
    canonicalize: (input) => input,
  },
  { kind: "unknown" },
);

/** 零开销原样透传编解码器，用于在模型或字典中显式声明任意动态载荷字段 */
export function unknown(): Codec<unknown, unknown> {
  return defaultUnknownCodec;
}
