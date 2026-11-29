import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import {
  arrayOf,
  Codec,
  isoDateTime,
  literal,
  Model,
  number,
  recordOf,
  string,
  tupleOf,
  type InferEncoded,
  type InferValue,
} from "../../src/index.ts";

const Metric = Model.define({
  fields: {
    count: number(),
    updatedAt: isoDateTime().alias("updated_at"),
  },
});

describe("containers (recordOf / tupleOf / arrayOf)", () => {
  test("recordOf 双向编解码任意字符串键字典并定位动态键错误路径", () => {
    const MetricsMap = recordOf(Metric);
    const decoded = MetricsMap.decode({
      views: { count: 10, updated_at: "2026-11-09T00:00:00Z" },
      likes: { count: 2, updated_at: "2026-11-09T01:00:00Z" },
    });

    expect(decoded.views?.count).toBe(10);
    expect(decoded.views?.updatedAt).toEqual(new Date("2026-11-09T00:00:00.000Z"));

    expect(MetricsMap.encode(decoded)).toStrictEqual({
      views: { count: 10, updated_at: "2026-11-09T00:00:00.000Z" },
      likes: { count: 2, updated_at: "2026-11-09T01:00:00.000Z" },
    });

    expect(
      MetricsMap.safeParse({
        views: { count: "bad", updated_at: "2026-11-09T00:00:00Z" },
      }),
    ).toMatchObject({
      ok: false,
      issues: [{ path: ["views", "count"], code: "type.number" }],
    });

    for (const invalid of [null, [], new Date(), new Map()]) {
      expect(MetricsMap.safeParse(invalid)).toMatchObject({
        ok: false,
        issues: [{ path: [], code: "type.object" }],
      });
    }
  });

  test("recordOf 独立追踪转换后键名冲突（即使对应值校验失败亦不吞没 record.duplicate_key），并安全处理 __proto__", () => {
    const Locale = literal("zh-CN", "en-US");
    const Messages = recordOf(Locale, string().trim().nonEmpty());

    const messages = Messages.decode({ "zh-CN": "  你好  " });
    expect(messages).toStrictEqual({ "zh-CN": "你好" });
    expect(Messages.encode(messages)).toStrictEqual({ "zh-CN": "你好" });

    expect(Messages.safeParse({ "fr-FR": "Bonjour" })).toMatchObject({
      ok: false,
      issues: [{ path: ["fr-FR"], code: "literal.no_match" }],
    });

    expectTypeOf<InferValue<typeof Messages>>().toEqualTypeOf<
      Partial<Record<"zh-CN" | "en-US", string>>
    >();
    expectTypeOf<InferEncoded<typeof Messages>>().toEqualTypeOf<
      Partial<Record<"zh-CN" | "en-US", string>>
    >();

    const TrimmedDict = recordOf(string().trim(), number());
    expect(TrimmedDict.safeDecode({ a: 1, " a ": 2 })).toMatchObject({
      ok: false,
      issues: [{ path: [" a "], code: "record.duplicate_key" }],
    });
    // 首项或次项的值校验失败时仍完整报告键碰撞错误
    expect(TrimmedDict.safeParse({ a: "bad", " a ": 2 })).toMatchObject({
      ok: false,
      issues: [
        { path: ["a"], code: "type.number" },
        { path: [" a "], code: "record.duplicate_key" },
      ],
    });
    expect(TrimmedDict.safeParse({ a: 1, " a ": "bad" })).toMatchObject({
      ok: false,
      issues: [
        { path: [" a "], code: "type.number" },
        { path: [" a "], code: "record.duplicate_key" },
      ],
    });

    const NonStringKey = Codec.define<string, string>({
      decode: () => 123 as unknown as string,
      encode: (x) => String(x),
    });
    expect(() => recordOf(NonStringKey, number()).safeParse({ a: 1 })).toThrow(TypeError);

    const RawDict = recordOf(string());
    const protoPayload: unknown = JSON.parse('{"__proto__":"safe"}');
    const decodedProto = RawDict.parse(protoPayload);
    expect(Object.getPrototypeOf(decodedProto)).toBe(Object.prototype);
    expect(Object.hasOwn(decodedProto, "__proto__")).toBe(true);
    expect(decodedProto["__proto__"]).toBe("safe");

    // @ts-expect-error recordOf 不接受带属性修饰的 Field
    expect(() => recordOf(string().optional())).toThrow(TypeError);
  });

  test("tupleOf 校验定长异构元组并保留各位置转换与错误下标", () => {
    const Range = tupleOf(isoDateTime(), number());
    const stamp = "2026-11-09T00:00:00.000Z";

    const decoded = Range.decode([stamp, 10]);
    expect(decoded).toStrictEqual([new Date(stamp), 10]);
    expect(Range.encode(decoded)).toStrictEqual([stamp, 10]);

    expectTypeOf<InferValue<typeof Range>>().toEqualTypeOf<[Date, number]>();
    expectTypeOf<InferEncoded<typeof Range>>().toEqualTypeOf<[string, number]>();

    expect(Range.safeParse("not-array")).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "type.array" }],
    });
    expect(Range.safeParse([stamp])).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "tuple.length" }],
    });
    expect(Range.safeParse([stamp, "bad"])).toMatchObject({
      ok: false,
      issues: [{ path: [1], code: "type.number" }],
    });
    expect(Range.safeDump("not-array")).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "type.array" }],
    });

    // @ts-expect-error tupleOf 不接受带属性修饰的 Field
    expect(() => tupleOf(string().optional())).toThrow(TypeError);
  });

  test("arrayOf 支持链式长度区间交集收紧（满足无条件交换律，不静默弱化已有下界）", () => {
    const BoundedTags = arrayOf(string().nonEmpty()).minLength(3).nonEmpty().maxLength(5);
    expect(Codec.inspect(BoundedTags)).toMatchObject({
      kind: "array",
      minLength: 3,
      maxLength: 5,
    });
    expect(Codec.inspect(arrayOf(string()).nonEmpty().minLength(3))).toStrictEqual(
      Codec.inspect(arrayOf(string()).minLength(3).nonEmpty()),
    );

    expect(BoundedTags.decode(["a", "b", "c"])).toStrictEqual(["a", "b", "c"]);
    expect(BoundedTags.safeDecode(["a", "b"])).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "array.min_length", params: { minLength: 3 } }],
    });
    expect(BoundedTags.safeEncode(["a", "b", "c", "d", "e", "f"])).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "array.max_length" }],
    });

    const PairArray = arrayOf(number()).length(2);
    expect(PairArray.decode([1, 2])).toStrictEqual([1, 2]);
    expect(PairArray.safeDecode([1])).toMatchObject({
      ok: false,
      issues: [{ code: "array.min_length" }],
    });

    expect(() => arrayOf(string()).minLength(-1)).toThrow(RangeError);
    expect(() => arrayOf(string()).minLength(3).maxLength(2)).toThrow(RangeError);
  });
});
