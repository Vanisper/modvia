export interface LengthBounds {
  readonly minLength?: number;
  readonly maxLength?: number;
}

export type LengthViolation = "min_length" | "max_length";

export function assertNonNegativeSafeInt(value: number, label: string): number {
  if (typeof value !== "number") {
    throw new TypeError(`${label} must be a number`);
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
  return value === 0 ? 0 : value;
}

export function validateLengthBounds(bounds: Readonly<LengthBounds>): void {
  if (bounds.minLength !== undefined) {
    assertNonNegativeSafeInt(bounds.minLength, "minLength");
  }
  if (bounds.maxLength !== undefined) {
    assertNonNegativeSafeInt(bounds.maxLength, "maxLength");
  }
  if (
    bounds.minLength !== undefined &&
    bounds.maxLength !== undefined &&
    bounds.maxLength < bounds.minLength
  ) {
    throw new RangeError("maxLength must be greater than or equal to minLength");
  }
}

/** 按集合交集收紧长度闭区间（满足交换律、结合律与幂等律，空集立即抛 RangeError） */
export function intersectLengthBounds(
  prev: Readonly<LengthBounds>,
  next: Readonly<LengthBounds>,
): LengthBounds {
  const prevMin =
    prev.minLength !== undefined
      ? assertNonNegativeSafeInt(prev.minLength, "minLength")
      : undefined;
  const prevMax =
    prev.maxLength !== undefined
      ? assertNonNegativeSafeInt(prev.maxLength, "maxLength")
      : undefined;
  const nextMin =
    next.minLength !== undefined
      ? assertNonNegativeSafeInt(next.minLength, "minLength")
      : undefined;
  const nextMax =
    next.maxLength !== undefined
      ? assertNonNegativeSafeInt(next.maxLength, "maxLength")
      : undefined;
  const minLength =
    prevMin !== undefined && nextMin !== undefined
      ? Math.max(prevMin, nextMin)
      : (nextMin ?? prevMin);
  const maxLength =
    prevMax !== undefined && nextMax !== undefined
      ? Math.min(prevMax, nextMax)
      : (nextMax ?? prevMax);
  if (minLength !== undefined && maxLength !== undefined && maxLength < minLength) {
    throw new RangeError("maxLength must be greater than or equal to minLength");
  }
  return {
    ...(minLength !== undefined ? { minLength } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
  };
}

export function checkLengthBounds(
  length: number,
  bounds: Readonly<LengthBounds>,
): LengthViolation | undefined {
  if (bounds.minLength !== undefined && !(length >= bounds.minLength)) {
    return "min_length";
  }
  if (bounds.maxLength !== undefined && !(length <= bounds.maxLength)) {
    return "max_length";
  }
  return undefined;
}
