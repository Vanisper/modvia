import { compact } from "../../codec/core/descriptor.ts";
import { builtinIssues } from "../../codec/core/issues.ts";
import { createFamily } from "../../codec/core/trait.ts";
import type { WithCodecTrait } from "../../codec/core/namespace.ts";
import type { Failed, StatefulCodecContext } from "../../codec/core/types.ts";

/** URL 编解码器自有链式方法特征 */
type UrlTrait = {
  /** 限制允许的协议白名单（如 .protocols("https", "http") 或 "https:"，后写覆盖） */
  protocols(...allowed: readonly [string, ...string[]]): unknown;
  /** 仅允许 https 协议（等价于 .protocols("https")） */
  https(): unknown;
};

/** 标准 URL 双向编解码器，支持协议白名单与 HTTPS 约束链式派生 */
export type UrlCodec<Encoded = string> = WithCodecTrait<string, Encoded, UrlTrait>;

interface UrlState {
  readonly allowedProtocols?: readonly string[] | undefined;
  readonly allowedSet?: ReadonlySet<string> | undefined;
}

interface GlobalUrlConstructor {
  new (input: string): { readonly protocol: string; readonly hostname: string };
}

const authorityProtocols = new Set(["http:", "https:", "ws:", "wss:", "ftp:"]);
const schemeSyntaxPattern = /^[a-zA-Z][a-zA-Z0-9+.-]*:?$/;
const nonAsciiWhitespace = /\s/;

/** 单遍扫描拦截 WHATWG URL 自动剥离或归一化的控制字符、空白、反斜杠及 RFC 3986 未转义非法字符 */
function hasForbiddenRawUrlChar(input: string): boolean {
  let hasNonAscii = false;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (
      code <= 0x20 ||
      code === 0x7f ||
      code === 0x22 || // "
      code === 0x3c || // <
      code === 0x3e || // >
      code === 0x5c || // \
      code === 0x5e || // ^
      code === 0x60 || // `
      code === 0x7b || // {
      code === 0x7c || // |
      code === 0x7d // }
    ) {
      return true;
    }
    if (code >= 0x80) hasNonAscii = true;
  }
  return hasNonAscii && nonAsciiWhitespace.test(input);
}

function normalizeProtocols(rawList: readonly string[]): {
  readonly allowedProtocols: readonly string[];
  readonly allowedSet: ReadonlySet<string>;
} {
  if (!Array.isArray(rawList)) {
    throw new TypeError("protocols must be an array of protocol strings");
  }
  if (rawList.length === 0) {
    throw new RangeError("protocols requires at least one protocol name");
  }
  const normalized = rawList.map((entry) => {
    if (typeof entry !== "string") {
      throw new TypeError("Each protocol must be a string");
    }
    if (!schemeSyntaxPattern.test(entry)) {
      throw new RangeError(`Invalid URL protocol scheme: "${entry}"`);
    }
    const lower = entry.toLowerCase();
    return lower.endsWith(":") ? lower : `${lower}:`;
  });
  const allowedSet = new Set(normalized);
  return { allowedProtocols: Object.freeze([...allowedSet]), allowedSet };
}

function validateUrl(input: unknown, ctx: StatefulCodecContext<UrlState>): string | Failed {
  if (typeof input !== "string") {
    return ctx.issue(builtinIssues.typeString());
  }
  const UrlCtor = (globalThis as { readonly URL?: GlobalUrlConstructor }).URL;
  if (!UrlCtor) {
    throw new Error("Global URL constructor is not available in this runtime");
  }
  if (input.length === 0 || hasForbiddenRawUrlChar(input)) {
    return ctx.issue(builtinIssues.formatUrl());
  }
  let parsed: { readonly protocol: string; readonly hostname: string };
  try {
    parsed = new UrlCtor(input);
  } catch {
    return ctx.issue(builtinIssues.formatUrl());
  }
  const protocol = parsed.protocol.toLowerCase();
  const afterProtocol = input.slice(parsed.protocol.length);
  if (
    authorityProtocols.has(protocol) &&
    (!afterProtocol.startsWith("//") || afterProtocol[2] === "/" || parsed.hostname.length === 0)
  ) {
    return ctx.issue(builtinIssues.formatUrl());
  }
  if (ctx.state.allowedSet !== undefined && !ctx.state.allowedSet.has(protocol)) {
    return ctx.issue(builtinIssues.urlProtocol(protocol, ctx.state.allowedProtocols!));
  }
  return input;
}

const defaultUrlCodec: UrlCodec = createFamily<UrlState>({
  state: {},
  sameType: true,
  decode: validateUrl,
  encode: validateUrl,
  descriptor: (state) =>
    compact({
      kind: "string" as const,
      format: "uri" as const,
      protocols: state.allowedProtocols,
    }),
  methods: {
    protocols: (...allowed: readonly [string, ...string[]]) => normalizeProtocols(allowed),
    https: () => normalizeProtocols(["https"]),
  },
})() as unknown as UrlCodec;

/** 标准 URL 双向编解码器，可通过 .protocols(...) 或 .https() 链式限制协议 */
export function url(): UrlCodec {
  return defaultUrlCodec;
}
