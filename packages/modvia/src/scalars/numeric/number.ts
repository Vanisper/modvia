const numberTextRegex = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function assertFiniteNumber(value: number, label: string): number {
  if (typeof value !== "number") {
    throw new TypeError(`${label} must be a number`);
  }
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`);
  }
  return value === 0 ? 0 : value;
}

export function parseFiniteNumberString(input: string): number | null {
  if (!numberTextRegex.test(input)) return null;
  const parsed = Number(input);
  if (!Number.isFinite(parsed)) return null;
  if (parsed === 0) {
    const expIndex = input.search(/[eE]/);
    const significand = expIndex === -1 ? input : input.slice(0, expIndex);
    if (/[1-9]/.test(significand)) {
      return null;
    }
    return 0;
  }
  return parsed;
}

export function formatFiniteNumber(value: number): string {
  return value === 0 ? "0" : String(value);
}
