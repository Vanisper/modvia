/** 可作为字面量与 .or() 哨兵的有限原始标量（不含 undefined、NaN 与 ±Infinity） */
export type PrimitiveLiteral = string | number | boolean | null;

export function isPrimitiveLiteral(value: unknown): value is PrimitiveLiteral {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** 判断目标值是否为按值不可变的 JS 原始值（供 .default() 直接接收非工厂原始默认值，含 bigint） */
export function isImmutablePrimitive(
  value: unknown,
): value is string | number | bigint | boolean | symbol | null | undefined {
  return value === null || (typeof value !== "object" && typeof value !== "function");
}

export function normalizeLiteral<T extends PrimitiveLiteral>(value: T): T {
  return Object.is(value, -0) ? (0 as T) : value;
}

export function deduplicateLiterals<T extends PrimitiveLiteral>(
  existing: readonly T[],
  added: readonly T[],
): readonly T[] {
  const result: T[] = [];
  for (const item of existing) {
    const normalized = normalizeLiteral(item);
    if (!result.includes(normalized)) {
      result.push(normalized);
    }
  }
  for (const candidate of added) {
    const normalized = normalizeLiteral(candidate);
    if (!result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return Object.freeze(result);
}

export function formatLiteral(value: PrimitiveLiteral): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (Object.is(value, -0)) return "0";
  return String(value);
}
