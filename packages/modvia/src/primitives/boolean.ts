import { builtinIssues } from "../codec/core/issues.ts";
import { createFamily } from "../codec/core/trait.ts";
import type { WithCodecTrait } from "../codec/core/namespace.ts";
import type { CodecContext, Failed } from "../codec/core/types.ts";
import {
  compileBooleanTokens,
  formatBooleanToken,
  parseBooleanToken,
  type BooleanTokenTable,
} from "../scalars/boolean.ts";

/** 布尔文本编解码器自有链式方法特征 */
type BooleanStringTrait = {
  /** 自定义真值与假值候选词列表（后写覆盖），编码端统一收敛至各自首个词 */
  tokens(truthy: readonly [string, ...string[]], falsy: readonly [string, ...string[]]): unknown;
  /** 开启大小写精确敏感匹配（默认不区分大小写） */
  caseSensitive(): unknown;
};

/** 布尔文本双向编解码器（string ↔ boolean），支持自定义真假词表与大小写敏感链式派生 */
export type BooleanStringCodec<Encoded = string> = WithCodecTrait<
  boolean,
  Encoded,
  BooleanStringTrait
>;

/** 原生布尔值双向编解码器（boolean ↔ boolean），可通过 .fromString() 切换为字符串传输介质 */
export type BooleanCodec = WithCodecTrait<
  boolean,
  boolean,
  Record<never, never>,
  {
    /** 切换外部编码表示为布尔字符串（string ↔ boolean，默认大小写不敏感匹配 "true" / "false"） */
    fromString(): BooleanStringCodec;
  }
>;

interface BooleanStringState {
  readonly table: BooleanTokenTable;
}

const initialBooleanTable = compileBooleanTokens(["true"], ["false"], false);

const defaultBooleanStringCodec = createFamily<BooleanStringState>({
  state: { table: initialBooleanTable },
  decode(input, context) {
    if (typeof input !== "string") {
      return context.issue(builtinIssues.typeString());
    }
    const { table } = context.state;
    const parsed = parseBooleanToken(input, table);
    if (parsed === null) {
      return context.issue(builtinIssues.formatBooleanString(table.rawTruthy, table.rawFalsy));
    }
    return parsed;
  },
  encode(input, context) {
    if (typeof input !== "boolean") {
      return context.issue(builtinIssues.typeBoolean());
    }
    return formatBooleanToken(input, context.state.table);
  },
  descriptor: (state) => ({
    kind: "booleanString",
    truthy: state.table.rawTruthy,
    falsy: state.table.rawFalsy,
    caseSensitive: state.table.caseSensitive,
  }),
  methods: {
    tokens:
      (truthy: readonly [string, ...string[]], falsy: readonly [string, ...string[]]) =>
      (prev) => ({
        table: compileBooleanTokens(truthy, falsy, prev.table.caseSensitive),
      }),
    caseSensitive: () => (prev) => ({
      table: prev.table.caseSensitive
        ? prev.table
        : compileBooleanTokens(prev.table.rawTruthy, prev.table.rawFalsy, true),
    }),
  },
})();

function convertBoolean(input: unknown, context: CodecContext): boolean | Failed {
  return typeof input === "boolean" ? input : context.issue(builtinIssues.typeBoolean());
}

const defaultBooleanCodec = createFamily({
  state: {},
  sameType: true,
  decode: convertBoolean,
  encode: convertBoolean,
  descriptor: { kind: "boolean" },
  derive: {
    fromString: () => defaultBooleanStringCodec,
  },
})() as unknown as BooleanCodec;

/** 布尔值双向编解码器，可通过 .fromString() 切换至字符串传输表示 */
export function boolean(): BooleanCodec {
  return defaultBooleanCodec;
}
