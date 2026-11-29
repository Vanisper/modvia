import net from "node:net";
import { runInNewContext } from "node:vm";
import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { compileBooleanTokens, parseBooleanToken } from "../../src/scalars/boolean.ts";
import {
  checkLengthBounds,
  intersectLengthBounds,
  validateLengthBounds,
} from "../../src/scalars/bounds/length.ts";
import {
  checkOrderedBounds,
  intersectOrderedBounds,
  validateContinuousBounds,
  validateDiscreteBigIntBounds,
  validateDiscreteIntBounds,
} from "../../src/scalars/bounds/ordered.ts";
import { isValidIpv4, isValidIpv6 } from "../../src/scalars/ip.ts";
import { parseBigIntString } from "../../src/scalars/numeric/bigint.ts";
import { parseSafeIntString } from "../../src/scalars/numeric/int.ts";
import { parseFiniteNumberString } from "../../src/scalars/numeric/number.ts";
import { sanitizeStatelessPattern } from "../../src/scalars/string.ts";
import {
  checkIsoDateString,
  checkIsoTimeString,
  isLeapYear,
  parseIsoDateTimeEpochMs,
} from "../../src/scalars/temporal.ts";

describe("pure scalar atoms (zero Codec coupling)", () => {
  test("有序区间与非负长度区间交集代数与 IEEE-754 离散空集拦截", () => {
    validateLengthBounds({ minLength: 2, maxLength: 5 });
    expect(() => validateLengthBounds({ minLength: 6, maxLength: 3 })).toThrow(RangeError);
    expect(() => validateLengthBounds({ minLength: "2" as unknown as number })).toThrow(TypeError);
    expect(checkLengthBounds(1, { minLength: 2, maxLength: 5 })).toBe("min_length");
    expect(checkLengthBounds(6, { minLength: 2, maxLength: 5 })).toBe("max_length");
    expect(checkLengthBounds(4, { minLength: 2, maxLength: 5 })).toBeUndefined();

    expect(intersectLengthBounds({ minLength: 5 }, { minLength: 1, maxLength: 10 })).toEqual({
      minLength: 5,
      maxLength: 10,
    });
    expect(intersectLengthBounds({ maxLength: -0 }, {})).toEqual({ maxLength: 0 });
    expect(Object.is(intersectLengthBounds({ maxLength: -0 }, {}).maxLength, 0)).toBe(true);

    validateContinuousBounds({
      lower: { value: 0, exclusive: true },
      upper: { value: 1, exclusive: false },
    });
    expect(() =>
      validateContinuousBounds({
        lower: { value: 1, exclusive: true },
        upper: { value: 1, exclusive: false },
      }),
    ).toThrow(RangeError);
    expect(() =>
      validateContinuousBounds({
        lower: { value: Number.MAX_VALUE, exclusive: true },
      }),
    ).toThrow(RangeError);
    expect(() =>
      validateContinuousBounds({
        upper: { value: -Number.MAX_VALUE, exclusive: true },
      }),
    ).toThrow(RangeError);
    expect(() =>
      validateContinuousBounds({
        lower: { value: 0, exclusive: true },
        upper: { value: Number.MIN_VALUE, exclusive: true },
      }),
    ).toThrow(RangeError);
    expect(() =>
      validateContinuousBounds({
        lower: { value: 1, exclusive: true },
        upper: { value: 1 + Number.EPSILON, exclusive: true },
      }),
    ).toThrow(RangeError);
    expect(() =>
      validateContinuousBounds({
        lower: { value: 1 - Number.EPSILON / 2, exclusive: true },
        upper: { value: 1, exclusive: true },
      }),
    ).toThrow(RangeError);
    validateContinuousBounds({
      lower: { value: 1, exclusive: true },
      upper: { value: 1 + Number.EPSILON, exclusive: false },
    });

    const mergedBounds = intersectOrderedBounds(
      { lower: { value: 10, exclusive: true } },
      { lower: { value: 5, exclusive: false }, upper: { value: 20, exclusive: false } },
    );
    expect(mergedBounds).toEqual({
      lower: { value: 10, exclusive: true },
      upper: { value: 20, exclusive: false },
    });
    expect(
      intersectOrderedBounds(
        { lower: { value: 5, exclusive: false } },
        { lower: { value: 5, exclusive: true } },
      ),
    ).toEqual({ lower: { value: 5, exclusive: true } });

    expect(() =>
      validateDiscreteIntBounds({
        lower: { value: 1, exclusive: true },
        upper: { value: 2, exclusive: true },
      }),
    ).toThrow(RangeError);
    expect(() =>
      validateDiscreteBigIntBounds({
        lower: { value: 10n, exclusive: true },
        upper: { value: 11n, exclusive: true },
      }),
    ).toThrow(RangeError);

    expect(
      checkOrderedBounds(0, {
        lower: { value: 0, exclusive: true },
      }),
    ).toBe("gt");
  });

  test("词法解析、正则真实内部槽守卫、公历换算与 IPv6 预言机对拍", () => {
    expect(Object.is(parseSafeIntString("-0"), 0)).toBe(true);
    expect(parseSafeIntString("9007199254740993")).toBeNull();
    expect(Object.is(parseFiniteNumberString("-0.0"), 0)).toBe(true);
    expect(Object.is(parseFiniteNumberString("0e-400"), 0)).toBe(true);
    expect(parseFiniteNumberString("1e999")).toBeNull();
    expect(parseFiniteNumberString("1e-400")).toBeNull();
    expect(parseFiniteNumberString("-1e-400")).toBeNull();
    expect(parseFiniteNumberString("5e-324")).toBe(Number.MIN_VALUE);
    expect(parseBigIntString("9007199254740993")).toBe(9007199254740993n);

    const table = compileBooleanTokens(["ON"], ["OFF"], false);
    expect(parseBooleanToken("on", table)).toBe(true);
    expect(parseBooleanToken("1", table)).toBeNull();
    expect(() => compileBooleanTokens("yes" as unknown as [string], ["no"], false)).toThrow(
      TypeError,
    );
    expect(() => compileBooleanTokens([""], ["no"], false)).toThrow(RangeError);

    const crossRealmRegex = runInNewContext("/^abc$/gi") as RegExp;
    const sanitized = sanitizeStatelessPattern(crossRealmRegex);
    expect(sanitized.flags).toBe("i");
    expect(() =>
      sanitizeStatelessPattern({
        [Symbol.toStringTag]: "RegExp",
        source: "^abc$",
        flags: "",
      } as unknown as RegExp),
    ).toThrow(TypeError);

    expect(isLeapYear(2000)).toBe(true);
    expect(isLeapYear(1900)).toBe(false);
    expect(checkIsoDateString("2024-02-29")).toBe("ok");
    expect(checkIsoDateString("2025-02-29")).toBe("invalid_calendar");
    expect(checkIsoTimeString("23:59:59.5")).toBe("ok");
    expect(checkIsoTimeString("24:00:00")).toBe("invalid_clock");
    expect(Object.is(parseIsoDateTimeEpochMs("1970-01-01T00:00:00.000Z"), 0)).toBe(true);
    expect(Object.is(parseIsoDateTimeEpochMs("1970-01-01T00:00:00-00:00"), 0)).toBe(true);
    expect(parseIsoDateTimeEpochMs("1969-12-31T23:59:59.123999Z")).toBe(-877);
    expect(parseIsoDateTimeEpochMs("1970-01-01T00:00:00.5Z")).toBe(500);
    expect(parseIsoDateTimeEpochMs("1970-01-01T00:00:00.05Z")).toBe(50);
    expect(parseIsoDateTimeEpochMs("1970-01-01T00:00:00.005999Z")).toBe(5);
    expect(Number.isFinite(parseIsoDateTimeEpochMs("+000000-02-29T00:00:00Z"))).toBe(true);
    expect(Number.isFinite(parseIsoDateTimeEpochMs("-000004-02-29T00:00:00Z"))).toBe(true);
    expect(Number.isFinite(parseIsoDateTimeEpochMs("-000400-02-29T00:00:00Z"))).toBe(true);
    expect(Number.isNaN(parseIsoDateTimeEpochMs("-000100-02-29T00:00:00Z"))).toBe(true);
    expect(Number.isNaN(parseIsoDateTimeEpochMs("1970-01-01T00:00:00."))).toBe(true);
    expect(Number.isNaN(parseIsoDateTimeEpochMs("1970-01-01T00:00:00.Z"))).toBe(true);
    expect(Number.isNaN(parseIsoDateTimeEpochMs("1970-01-01T00:00:00.12xZ"))).toBe(true);
    expect(Number.isNaN(parseIsoDateTimeEpochMs("1970-01-01T00:00:00.123xZ"))).toBe(true);
    expect(Number.isNaN(parseIsoDateTimeEpochMs("1970-01-01T00:00:00.1234x+08:00"))).toBe(true);
    expect(Number.isNaN(parseIsoDateTimeEpochMs("2016-12-31T23:59:60Z"))).toBe(true);
    expect(parseIsoDateTimeEpochMs("+999999-01-01T00:00:00Z")).toBe(Number.POSITIVE_INFINITY);

    expect(isValidIpv4("192.168.1.1")).toBe(true);
    expect(isValidIpv4("192.168.01.1")).toBe(false);
    expect(isValidIpv6("::ffff:192.0.2.128")).toBe(true);
    expect(isValidIpv6("192.0.2.1::")).toBe(false);
    expect(isValidIpv6("2001:db8:192.0.2.1::")).toBe(false);
    expect(isValidIpv6("2001::85a3::7334")).toBe(false);

    const ipv6Segment = fc.constantFrom(
      "",
      "0",
      "1",
      "ffff",
      "2001",
      "db8",
      "192.0.2.1",
      "256.0.0.1",
      "abcde",
    );
    fc.assert(
      fc.property(
        fc.array(ipv6Segment, { minLength: 1, maxLength: 9 }),
        fc.constantFrom(":", "::"),
        (parts, sep) => {
          const candidate = parts.join(sep);
          expect(isValidIpv6(candidate)).toBe(net.isIPv6(candidate));
        },
      ),
      { numRuns: 1000 },
    );
  });
});
