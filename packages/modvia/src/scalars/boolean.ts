export interface BooleanTokenTable {
  readonly rawTruthy: readonly [string, ...string[]];
  readonly rawFalsy: readonly [string, ...string[]];
  readonly caseSensitive: boolean;
  readonly truthySet: ReadonlySet<string>;
  readonly falsySet: ReadonlySet<string>;
}

export function assertBooleanTokenArray(
  list: unknown,
  label: "truthy" | "falsy",
): readonly [string, ...string[]] {
  if (!Array.isArray(list)) {
    throw new TypeError(`${label} list must be an array of strings`);
  }
  if (list.length === 0) {
    throw new RangeError(`${label} list must contain at least one string`);
  }
  for (const token of list) {
    if (typeof token !== "string") {
      throw new TypeError("Boolean string tokens must be strings");
    }
    if (token.length === 0) {
      throw new RangeError("Boolean string tokens must be non-empty strings");
    }
  }
  return Object.freeze([...list]) as unknown as readonly [string, ...string[]];
}

export function compileBooleanTokens(
  rawTruthy: readonly [string, ...string[]],
  rawFalsy: readonly [string, ...string[]],
  caseSensitive: boolean,
): BooleanTokenTable {
  const frozenTruthy = assertBooleanTokenArray(rawTruthy, "truthy");
  const frozenFalsy = assertBooleanTokenArray(rawFalsy, "falsy");
  const normalizeToken = (token: string): string => (caseSensitive ? token : token.toLowerCase());
  const truthySet = new Set(frozenTruthy.map(normalizeToken));
  const falsySet = new Set(frozenFalsy.map(normalizeToken));
  for (const token of truthySet) {
    if (falsySet.has(token)) {
      throw new RangeError(`Overlapping boolean token "${token}" in truthy and falsy sets`);
    }
  }
  return { rawTruthy: frozenTruthy, rawFalsy: frozenFalsy, caseSensitive, truthySet, falsySet };
}

export function parseBooleanToken(
  input: string,
  table: Readonly<BooleanTokenTable>,
): boolean | null {
  const key = table.caseSensitive ? input : input.toLowerCase();
  if (table.truthySet.has(key)) return true;
  if (table.falsySet.has(key)) return false;
  return null;
}

export function formatBooleanToken(value: boolean, table: Readonly<BooleanTokenTable>): string {
  return value ? table.rawTruthy[0] : table.rawFalsy[0];
}
