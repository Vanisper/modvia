const FLAG_ENTRIES: readonly { readonly flag: string; readonly prop: keyof RegExp }[] = [
  { flag: "d", prop: "hasIndices" },
  { flag: "g", prop: "global" },
  { flag: "i", prop: "ignoreCase" },
  { flag: "m", prop: "multiline" },
  { flag: "s", prop: "dotAll" },
  { flag: "u", prop: "unicode" },
  { flag: "v", prop: "unicodeSets" as keyof RegExp },
  { flag: "y", prop: "sticky" },
];

function extractRegExpParts(value: unknown): { source: string; flags: string } | null {
  if (typeof value !== "object" || value === null || value === RegExp.prototype) {
    return null;
  }
  try {
    // 直接通过 Reflect.get 调用 RegExp.prototype 原生访问器校验 [[RegExpMatcher]] 与 [[OriginalFlags]] 内部槽，
    // 零正则执行（不改写跨上下文 /g 正则的 lastIndex）且拦截 Object.create(RegExp.prototype) 与 Proxy 伪造
    const source = String(Reflect.get(RegExp.prototype, "source", value));
    let flags = "";
    for (const entry of FLAG_ENTRIES) {
      if (Reflect.get(RegExp.prototype, entry.prop, value) === true) {
        flags += entry.flag;
      }
    }
    return { source, flags };
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/** 剥离正则表达式中的全局有状态标志（g），拒绝改变锚点语义的粘滞标志（y），确保重复校验幂等 */
export function sanitizeStatelessPattern(pattern: RegExp): RegExp {
  const parts = extractRegExpParts(pattern);
  if (parts === null) {
    throw new TypeError("pattern must be a RegExp instance");
  }
  if (parts.flags.includes("y")) {
    throw new RangeError(
      'Sticky flag "y" is stateful and not supported in pattern(); use "^" anchor instead',
    );
  }
  return new RegExp(parts.source, parts.flags.replace(/g/g, ""));
}
