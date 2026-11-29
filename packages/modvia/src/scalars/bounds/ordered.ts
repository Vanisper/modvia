export interface OrderedBound<N extends number | bigint> {
  readonly value: N;
  readonly exclusive: boolean;
}

export interface OrderedBounds<N extends number | bigint> {
  readonly lower?: OrderedBound<N>;
  readonly upper?: OrderedBound<N>;
}

export type OrderedViolation = "min" | "max" | "gt" | "lt";

const f64Scratch = new Float64Array(1);
const u64Scratch = new BigUint64Array(f64Scratch.buffer);

/** 计算严格大于 x 的最小 IEEE-754 双精度浮点数（用于开区间精确离散判空） */
export function nextFloatUp(x: number): number {
  if (Number.isNaN(x) || x === Number.POSITIVE_INFINITY) return x;
  if (x === Number.NEGATIVE_INFINITY) return -Number.MAX_VALUE;
  if (x === Number.MAX_VALUE) return Number.POSITIVE_INFINITY;
  if (x === 0) return Number.MIN_VALUE;
  if (x === -Number.MIN_VALUE) return 0;
  f64Scratch[0] = x;
  u64Scratch[0] = x > 0 ? u64Scratch[0]! + 1n : u64Scratch[0]! - 1n;
  const next = f64Scratch[0]!;
  return next === 0 ? 0 : next;
}

function normalizeBoundValue<N extends number | bigint>(value: N): N {
  if (typeof value === "number") {
    if (Number.isNaN(value)) {
      throw new RangeError("Ordered bound value cannot be NaN");
    }
    return value === 0 ? (0 as N) : value;
  }
  return value;
}

/** 按集合交集收紧全序上下界（满足交换律、结合律与幂等律） */
export function intersectOrderedBounds<N extends number | bigint>(
  prev: Readonly<OrderedBounds<N>>,
  next: Readonly<OrderedBounds<N>>,
): OrderedBounds<N> {
  const lower = mergeLowerBound(prev.lower, next.lower);
  const upper = mergeUpperBound(prev.upper, next.upper);
  return {
    ...(lower !== undefined ? { lower } : {}),
    ...(upper !== undefined ? { upper } : {}),
  };
}

function mergeLowerBound<N extends number | bigint>(
  a: OrderedBound<N> | undefined,
  b: OrderedBound<N> | undefined,
): OrderedBound<N> | undefined {
  if (a === undefined) {
    return b === undefined
      ? undefined
      : { value: normalizeBoundValue(b.value), exclusive: b.exclusive };
  }
  if (b === undefined) {
    return { value: normalizeBoundValue(a.value), exclusive: a.exclusive };
  }
  const av = normalizeBoundValue(a.value);
  const bv = normalizeBoundValue(b.value);
  if (av > bv) return { value: av, exclusive: a.exclusive };
  if (bv > av) return { value: bv, exclusive: b.exclusive };
  return { value: av, exclusive: a.exclusive || b.exclusive };
}

function mergeUpperBound<N extends number | bigint>(
  a: OrderedBound<N> | undefined,
  b: OrderedBound<N> | undefined,
): OrderedBound<N> | undefined {
  if (a === undefined) {
    return b === undefined
      ? undefined
      : { value: normalizeBoundValue(b.value), exclusive: b.exclusive };
  }
  if (b === undefined) {
    return { value: normalizeBoundValue(a.value), exclusive: a.exclusive };
  }
  const av = normalizeBoundValue(a.value);
  const bv = normalizeBoundValue(b.value);
  if (av < bv) return { value: av, exclusive: a.exclusive };
  if (bv < av) return { value: bv, exclusive: b.exclusive };
  return { value: av, exclusive: a.exclusive || b.exclusive };
}

export function validateContinuousBounds(bounds: Readonly<OrderedBounds<number>>): void {
  const { lower, upper } = bounds;
  if (lower !== undefined) {
    if (typeof lower.value !== "number") throw new TypeError("lower bound must be a number");
    if (!Number.isFinite(lower.value)) throw new RangeError("lower bound must be a finite number");
    if (lower.exclusive && lower.value === Number.MAX_VALUE) {
      throw new RangeError("No finite number is greater than Number.MAX_VALUE");
    }
  }
  if (upper !== undefined) {
    if (typeof upper.value !== "number") throw new TypeError("upper bound must be a number");
    if (!Number.isFinite(upper.value)) throw new RangeError("upper bound must be a finite number");
    if (upper.exclusive && upper.value === -Number.MAX_VALUE) {
      throw new RangeError("No finite number is less than -Number.MAX_VALUE");
    }
  }
  if (lower !== undefined && upper !== undefined) {
    if (upper.value < lower.value) {
      throw new RangeError("Upper bound must be greater than or equal to lower bound");
    }
    if (upper.value === lower.value && (lower.exclusive || upper.exclusive)) {
      throw new RangeError("Empty numeric interval: exclusive bound cannot equal opposite bound");
    }
    const minCandidate = lower.exclusive ? nextFloatUp(lower.value) : lower.value;
    if (upper.exclusive ? !(minCandidate < upper.value) : minCandidate > upper.value) {
      throw new RangeError(
        "Empty numeric interval: no representable finite IEEE-754 number satisfies bounds",
      );
    }
  }
}

export function validateDiscreteIntBounds(bounds: Readonly<OrderedBounds<number>>): void {
  const { lower, upper } = bounds;
  if (lower !== undefined) {
    if (typeof lower.value !== "number") throw new TypeError("lower bound must be a number");
    if (!Number.isSafeInteger(lower.value)) {
      throw new RangeError("lower bound must be a safe integer");
    }
  }
  if (upper !== undefined) {
    if (typeof upper.value !== "number") throw new TypeError("upper bound must be a number");
    if (!Number.isSafeInteger(upper.value)) {
      throw new RangeError("upper bound must be a safe integer");
    }
  }
  if (lower?.exclusive && lower.value === Number.MAX_SAFE_INTEGER) {
    throw new RangeError("No safe integer is greater than MAX_SAFE_INTEGER");
  }
  if (upper?.exclusive && upper.value === Number.MIN_SAFE_INTEGER) {
    throw new RangeError("No safe integer is less than MIN_SAFE_INTEGER");
  }
  if (lower !== undefined && upper !== undefined) {
    const effectiveMin = lower.exclusive ? lower.value + 1 : lower.value;
    const effectiveMax = upper.exclusive ? upper.value - 1 : upper.value;
    if (effectiveMax < effectiveMin) {
      throw new RangeError(
        "Empty integer interval: upper bound leaves no valid integer above lower bound",
      );
    }
  }
}

export function validateDiscreteBigIntBounds(bounds: Readonly<OrderedBounds<bigint>>): void {
  const { lower, upper } = bounds;
  if (lower !== undefined && typeof lower.value !== "bigint") {
    throw new TypeError("lower bound must be a bigint");
  }
  if (upper !== undefined && typeof upper.value !== "bigint") {
    throw new TypeError("upper bound must be a bigint");
  }
  if (lower !== undefined && upper !== undefined) {
    const effectiveMin = lower.exclusive ? lower.value + 1n : lower.value;
    const effectiveMax = upper.exclusive ? upper.value - 1n : upper.value;
    if (effectiveMax < effectiveMin) {
      throw new RangeError(
        "Empty bigint interval: upper bound leaves no valid bigint above lower bound",
      );
    }
  }
}

export function checkOrderedBounds<N extends number | bigint>(
  value: N,
  bounds: Readonly<OrderedBounds<N>>,
): OrderedViolation | undefined {
  const { lower, upper } = bounds;
  if (lower !== undefined) {
    if (lower.exclusive) {
      if (!(value > lower.value)) return "gt";
    } else if (!(value >= lower.value)) {
      return "min";
    }
  }
  if (upper !== undefined) {
    if (upper.exclusive) {
      if (!(value < upper.value)) return "lt";
    } else if (!(value <= upper.value)) {
      return "max";
    }
  }
  return undefined;
}
