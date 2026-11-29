import { runInNewContext } from "node:vm";
import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import {
  bigint,
  boolean,
  Codec,
  int,
  isoDateTime,
  literal,
  Model,
  number,
  string,
  unknown,
  ValidationError,
  type InferEncoded,
  type InferValue,
} from "../../src/index.ts";

const instant = isoDateTime();

describe("primitive codecs", () => {
  test("string 支持链式 trim、长度交集收紧、patternFlags 反射与真实 RegExp 槽校验", () => {
    const slug = string()
      .trim()
      .minLength(2)
      .maxLength(8)
      .pattern(/^[a-z0-9-]+$/g);

    expect(slug.decode("  ab-12  ")).toBe("ab-12");
    expect(slug.decode("  ab-12  ")).toBe("ab-12");
    expect(slug.encode("  ab-12  ")).toBe("ab-12");
    expect(slug.safeDecode(" a ")).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "string.min_length" }],
    });
    expect(slug.safeDecode("too-long-slug")).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "string.max_length" }],
    });
    expect(slug.safeDecode("Bad_Slug")).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "string.pattern" }],
    });

    const reversedOrder = string().minLength(5).trim();
    expect(reversedOrder.safeDecode("  a  ")).toMatchObject({
      ok: false,
      issues: [{ code: "string.min_length" }],
    });

    // 长度区间按集合交集收紧：minLength(5).nonEmpty() 保持 5，换序完全等价
    expect(Codec.inspect(string().minLength(5).nonEmpty())).toStrictEqual({
      kind: "string",
      trim: false,
      minLength: 5,
    });
    expect(Codec.inspect(string().nonEmpty().minLength(5))).toStrictEqual(
      Codec.inspect(string().minLength(5).nonEmpty()),
    );
    expect(() => string().minLength(10).maxLength(20).minLength(25)).toThrow(RangeError);

    // patternFlags 完整记录非 g 标志，并拦截伪造 Symbol.toStringTag 的假正则对象
    expect(Codec.inspect(string().pattern(/^[a-z]+$/i))).toStrictEqual({
      kind: "string",
      trim: false,
      pattern: "^[a-z]+$",
      patternFlags: "i",
    });
    const fakeRegex = { [Symbol.toStringTag]: "RegExp", source: "a", flags: "" };
    expect(() => string().pattern(fakeRegex as unknown as RegExp)).toThrow(TypeError);

    const pinCode = string().length(4).pattern(/^\d+$/);
    expect(pinCode.decode("0420")).toBe("0420");
    expect(string().minLength(2).decode("🙂")).toBe("🙂");

    for (const invalid of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => string().minLength(invalid)).toThrow(RangeError);
      expect(() => string().maxLength(invalid)).toThrow(RangeError);
      expect(() => string().length(invalid)).toThrow(RangeError);
    }
    expect(() => string().minLength("3" as unknown as number)).toThrow(TypeError);
    expect(() => string().minLength(5).maxLength(3)).toThrow(RangeError);
    expect(() => string().maxLength(0).nonEmpty()).toThrow(RangeError);
    expect(() => string().pattern(/abc/y)).toThrow(RangeError);
    const foreignRegex = runInNewContext("/^[a-z]+$/g") as RegExp;
    foreignRegex.lastIndex = 2;
    expect(string().pattern(foreignRegex).decode("abc")).toBe("abc");
    expect(foreignRegex.lastIndex).toBe(2);
    expect(() => string().pattern(Object.create(RegExp.prototype) as RegExp)).toThrow(TypeError);
    expect(() =>
      string().pattern(
        Object.assign(Object.create(RegExp.prototype), { source: "^a$", flags: "" }),
      ),
    ).toThrow(TypeError);
    expect(() => string().pattern(new Proxy(/a/, {}))).toThrow(TypeError);
    // @ts-expect-error pattern 必须为 RegExp 实例
    expect(() => string().pattern("^a$")).toThrow(TypeError);
  });

  test("number、int、boolean 与 literal 统一 -0 → 0、按区间交集收紧并精确拦截 IEEE-754 空区间", () => {
    // 原生 number 与 int 双端统一将 -0 归一为 0
    expect(Object.is(number().decode(-0), 0)).toBe(true);
    expect(Object.is(number().encode(-0), 0)).toBe(true);
    expect(Object.is(int().decode(-0), 0)).toBe(true);
    expect(Object.is(int().encode(-0), 0)).toBe(true);
    const minNegZeroDesc = Codec.inspect(number().min(-0));
    expect(minNegZeroDesc).toStrictEqual({ kind: "number", min: 0 });
    if (minNegZeroDesc.kind === "number") {
      expect(Object.is(minNegZeroDesc.min, 0)).toBe(true);
    }

    // 数值区间交集收紧：不会静默弱化已有上下界，且满足无条件交换律
    expect(Codec.inspect(number().min(10).positive())).toStrictEqual({ kind: "number", min: 10 });
    expect(Codec.inspect(number().gt(10).min(5))).toStrictEqual({
      kind: "number",
      exclusiveMin: 10,
    });
    expect(Codec.inspect(number().min(0).positive())).toStrictEqual({
      kind: "number",
      exclusiveMin: 0,
    });
    expect(Codec.inspect(number().positive().min(0))).toStrictEqual({
      kind: "number",
      exclusiveMin: 0,
    });

    // IEEE-754 极值开区间与相邻浮点数开区间在定义期立即拦截
    expect(() => number().gt(Number.MAX_VALUE)).toThrow(RangeError);
    expect(() => number().lt(-Number.MAX_VALUE)).toThrow(RangeError);
    expect(() => number().gt(0).lt(Number.MIN_VALUE)).toThrow(RangeError);
    expect(() =>
      number()
        .gt(1)
        .lt(1 + Number.EPSILON),
    ).toThrow(RangeError);

    const percentage = number().min(0).max(100);
    expect(percentage.decode(0)).toBe(0);
    expect(percentage.encode(100)).toBe(100);
    expect(percentage.safeDecode(-0.1)).toMatchObject({
      ok: false,
      issues: [{ code: "number.min" }],
    });
    expect(percentage.safeEncode(100.1)).toMatchObject({
      ok: false,
      issues: [{ code: "number.max" }],
    });

    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "1"]) {
      expect(percentage.safeParse(invalid)).toMatchObject({
        ok: false,
        issues: [{ code: "type.number" }],
      });
    }
    expect(() => number().min("0" as unknown as number)).toThrow(TypeError);
    expect(() => number().min(Number.NaN)).toThrow(RangeError);
    expect(() => number().min(10).max(5)).toThrow(RangeError);
    expect(() => number().gt(5).max(5)).toThrow(RangeError);
    expect(() => number().min(5).lt(5)).toThrow(RangeError);

    const flag = boolean();
    expect(flag.decode(false)).toBe(false);
    expect(flag.safeParse(0)).toMatchObject({
      ok: false,
      issues: [{ code: "type.boolean" }],
    });

    expect(() => Reflect.apply(literal, undefined, [])).toThrow(RangeError);
    const role = literal("admin", "member");
    expect(role.decode("admin")).toBe("admin");
    expect(role.safeParse("guest")).toMatchObject({
      ok: false,
      issues: [{ code: "literal.no_match" }],
    });

    const port = int().min(1).max(65535);
    expect(port.decode(8080)).toBe(8080);
    expect(port.encode(443)).toBe(443);
    expect(() => int().min("1" as unknown as number)).toThrow(TypeError);
    expect(() => int().min(1.5)).toThrow(RangeError);
    expect(() => int().gt(1).lt(2)).toThrow(RangeError);
    expect(() => int().gt(Number.MAX_SAFE_INTEGER)).toThrow(RangeError);

    const passthrough = unknown();
    const complex = { nested: [1, true, null] };
    expect(passthrough.decode(complex)).toBe(complex);
    expect(passthrough.encode(undefined)).toBeUndefined();
  });

  test("int、number、bigint 与 boolean 统一通过 .fromString() 切换字符串传输介质，并拦截下溢与非法词表", () => {
    const PortA = int().min(1).max(65535).fromString();
    const PortB = int().fromString().min(1).max(65535);
    expectTypeOf<InferValue<typeof PortA>>().toEqualTypeOf<number>();
    expectTypeOf<InferEncoded<typeof PortA>>().toEqualTypeOf<string>();

    for (const Port of [PortA, PortB]) {
      expect(Port.decode("8080")).toBe(8080);
      expect(Port.encode(8080)).toBe("8080");
      expect(Port.safeDecode("0")).toMatchObject({ ok: false, issues: [{ code: "integer.min" }] });
      expect(Port.safeEncode(70000)).toMatchObject({
        ok: false,
        issues: [{ code: "integer.max" }],
      });
      for (const invalid of ["", "  ", "8080px", "1.5", "0x10", "9007199254740993"]) {
        expect(Port.safeDecode(invalid)).toMatchObject({
          ok: false,
          issues: [{ code: "format.integer_string" }],
        });
      }
    }
    expect(Object.is(int().fromString().decode("-0"), 0)).toBe(true);
    expect(int().fromString().encode(-0)).toBe("0");

    const Ratio = number().gt(0).max(1).fromString();
    expect(Ratio.decode("0.25")).toBe(0.25);
    expect(Ratio.decode("1e-2")).toBe(0.01);
    expect(Ratio.encode(0.25)).toBe("0.25");
    // 非零极小文本下溢为 0 时拒绝放行，避免无声数据丢失
    expect(number().fromString().safeDecode("1e-400")).toMatchObject({
      ok: false,
      issues: [{ code: "format.number_string" }],
    });
    expect(number().fromString().safeDecode("-1e-400")).toMatchObject({
      ok: false,
      issues: [{ code: "format.number_string" }],
    });
    expect(Object.is(number().fromString().decode("-0.0"), 0)).toBe(true);

    const NativeBig = bigint().positive();
    expect(NativeBig.decode(42n)).toBe(42n);
    expect(NativeBig.safeDecode(0n)).toMatchObject({ ok: false, issues: [{ code: "bigint.gt" }] });
    expect(() => bigint().gt(1n).lt(2n)).toThrow(RangeError);

    const BigText = NativeBig.fromString();
    expect(BigText.decode("900719925474099312345")).toBe(900719925474099312345n);
    expect(BigText.encode(900719925474099312345n)).toBe("900719925474099312345");

    const BoolText = boolean().describe("Feature flag").fromString();
    expect(BoolText.decode("TRUE")).toBe(true);
    expect(BoolText.encode(true)).toBe("true");

    const mutableTruthy: [string, ...string[]] = ["YES", "1"];
    const CustomBool = BoolText.tokens(mutableTruthy, ["NO", "0"]);
    mutableTruthy[0] = "MUTATED";
    expect(CustomBool.decode("yes")).toBe(true);
    expect(CustomBool.decode("0")).toBe(false);
    expect(CustomBool.encode(true)).toBe("YES");
    expect(CustomBool.caseSensitive().safeDecode("yes")).toMatchObject({
      ok: false,
      issues: [{ code: "format.boolean_string" }],
    });
    expect(boolean().fromString().caseSensitive().tokens(["Yes"], ["yes"]).decode("yes")).toBe(
      false,
    );
    expect(() => boolean().fromString().tokens(["on"], ["ON"])).toThrow(RangeError);
    expect(() =>
      boolean()
        .fromString()
        .tokens([] as unknown as ["a"], ["no"]),
    ).toThrow(RangeError);
    expect(() =>
      boolean()
        .fromString()
        .tokens([123 as unknown as string], ["no"]),
    ).toThrow(TypeError);
  });

  test("isoDateTime 支持四位年、扩展年份、原生极值与跨上下文子类实例", () => {
    for (const [input, utc] of [
      ["0000-01-01T00:00:00+00:01", "-000001-12-31T23:59:00.000Z"],
      ["9999-12-31T23:59:59.999-00:01", "+010000-01-01T00:00:59.999Z"],
      ["+001970-01-01T00:00:00Z", "1970-01-01T00:00:00.000Z"],
    ] as const) {
      const date = instant.decode(input);
      expect(instant.encode(date)).toBe(utc);
      expect(instant.decode(utc).getTime()).toBe(date.getTime());
    }

    for (const [input, utc, time] of [
      ["-271821-04-19T00:01:00-23:59", "-271821-04-20T00:00:00.000Z", -8.64e15],
      ["+275760-09-13T23:59:00+23:59", "+275760-09-13T00:00:00.000Z", 8.64e15],
    ] as const) {
      expect(instant.decode(input).getTime()).toBe(time);
      expect(instant.encode(new Date(time))).toBe(utc);
      expect(instant.decode(utc).getTime()).toBe(time);
    }

    const Event = Model.define({ fields: { at: instant.alias("starts_at") } });
    for (const input of ["-271821-04-19T00:00:59.999-23:59", "+275760-09-13T23:59:00.001+23:59"]) {
      expect(Event.safeDecode({ starts_at: input })).toMatchObject({
        ok: false,
        issues: [{ path: ["starts_at"], code: "date.out_of_range" }],
      });
    }

    class DisplayDate extends Date {
      override toISOString() {
        return "本地展示文本";
      }
    }
    const foreignDate = runInNewContext("new Date(0)") as Date;
    for (const value of [new DisplayDate(0), foreignDate]) {
      const encoded = instant.encode(value);
      expect(encoded).toBe("1970-01-01T00:00:00.000Z");
      expect(instant.decode(encoded).getTime()).toBe(0);
    }
    for (const fakeDate of [Object.create(Date.prototype) as Date, new Proxy(new Date(0), {})]) {
      expect(instant.safeDump(fakeDate)).toMatchObject({
        ok: false,
        issues: [{ code: "type.date" }],
      });
      expect(() => instant.dump(fakeDate)).toThrow(ValidationError);
    }
  });
});
