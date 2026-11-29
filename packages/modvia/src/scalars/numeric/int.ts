const integerTextPattern = /^[+-]?\d+$/;

export function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

export function assertSafeInteger(value: number, label: string): number {
  if (typeof value !== "number") {
    throw new TypeError(`${label} must be a number`);
  }
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer`);
  }
  return value === 0 ? 0 : value;
}

export function parseSafeIntString(input: string): number | null {
  if (!integerTextPattern.test(input)) return null;
  const parsed = Number(input);
  if (!Number.isSafeInteger(parsed)) return null;
  return parsed === 0 ? 0 : parsed;
}

export function formatSafeInt(value: number): string {
  return value === 0 ? "0" : String(value);
}
