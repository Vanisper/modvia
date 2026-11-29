import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import {
  email,
  ipv4,
  ipv6,
  isoDate,
  isoTime,
  jsonOf,
  jsonString,
  url,
  uuid,
  type JsonValue,
} from "../../src/formats.ts";
import {
  Alias,
  arrayOf,
  Codec,
  int,
  Model,
  string,
  type InferEncoded,
  type InferValue,
} from "../../src/index.ts";

describe("modvia/formats", () => {
  test("uuid 与 email 执行双向格式校验、幂等规范化及顶级域/Punycode 边界守卫", () => {
    const Uuid = uuid();
    expect(Uuid.decode("550E8400-E29B-41D4-A716-446655440000")).toBe(
      "550e8400-e29b-41d4-a716-446655440000",
    );
    expect(Uuid.encode("550E8400-E29B-41D4-A716-446655440000")).toBe(
      "550e8400-e29b-41d4-a716-446655440000",
    );
    expect(Uuid.safeDecode("bad-uuid")).toMatchObject({
      ok: false,
      issues: [{ code: "format.uuid" }],
    });
    expect(Uuid.safeEncode("bad-uuid")).toMatchObject({
      ok: false,
      issues: [{ code: "format.uuid" }],
    });
    expect(Codec.inspect(Uuid)).toStrictEqual({ kind: "string", format: "uuid" });

    const Email = email().trim().lowercase();
    expect(Codec.inspect(Email)).toStrictEqual({
      kind: "string",
      format: "email",
      trim: true,
      lowercase: true,
      maxLength: 254,
    });
    expect(Email.decode("  User.Name+tag@Example.COM ")).toBe("user.name+tag@example.com");
    expect(Email.encode("User@Example.COM")).toBe("user@example.com");
    // 支持国际化 Punycode 顶级域（如 .中国 -> xn--fiqs8s）
    expect(Email.decode("ops@example.xn--fiqs8s")).toBe("ops@example.xn--fiqs8s");

    for (const invalid of [
      "plain",
      "@example.com",
      "a..b@example.com",
      ".a@example.com",
      "a.@example.com",
      "a@b",
      "user@bad-.com",
      "user@-bad.com",
      `${"a".repeat(65)}@example.com`,
      `a@b.${"c".repeat(64)}`, // 末尾顶级域超过 63 字符上限
      "a@b.xn--",
      "a@b.xn--bad-",
    ]) {
      expect(Email.safeDecode(invalid)).toMatchObject({
        ok: false,
        issues: [{ code: "format.email" }],
      });
      expect(Email.safeEncode(invalid)).toMatchObject({
        ok: false,
        issues: [{ code: "format.email" }],
      });
    }
  });

  test("url、ipv4 与 ipv6 严格校验协议词法、控制字符、反斜杠与 IPv6 压缩内嵌边界", () => {
    const HttpsOnly = url().https();
    expect(HttpsOnly.decode("https://modvia.dev/docs?v=1")).toBe("https://modvia.dev/docs?v=1");
    expect(HttpsOnly.safeDecode("http://modvia.dev")).toMatchObject({
      ok: false,
      issues: [{ code: "url.protocol" }],
    });
    expect(HttpsOnly.safeDecode("javascript:alert(1)")).toMatchObject({
      ok: false,
      issues: [{ code: "url.protocol" }],
    });
    for (const badUrl of [
      "https://example.com/with space",
      "https:example.com",
      "https:///only-path",
      "https://example.com\x00",
      "\x00mailto:a@b.com",
      "https://example.com\x1b",
      "https://example.com\x7f",
      "https://\\example.com",
      "https://example.com/<script>",
    ]) {
      expect(url().safeDecode(badUrl)).toMatchObject({
        ok: false,
        issues: [{ code: "format.url" }],
      });
      expect(url().safeEncode(badUrl)).toMatchObject({
        ok: false,
        issues: [{ code: "format.url" }],
      });
    }

    expect(url().protocols("https", "http").decode("http://modvia.dev")).toBe("http://modvia.dev");
    expect(() => url().protocols(...([] as unknown as ["https"]))).toThrow(RangeError);
    expect(() => url().protocols("https://")).toThrow(RangeError);
    expect(() => url().protocols("123")).toThrow(RangeError);
    expect(() => url().protocols(123 as unknown as string)).toThrow(TypeError);

    const v4 = ipv4();
    expect(v4.decode("192.168.0.1")).toBe("192.168.0.1");
    for (const invalid of ["256.0.0.1", "192.168.01.1", "1.2.3", "1.2.3.4.5", "abc"]) {
      expect(v4.safeDecode(invalid)).toMatchObject({
        ok: false,
        issues: [{ code: "format.ipv4" }],
      });
    }

    const v6 = ipv6();
    for (const valid of [
      "2001:0db8:85a3:0000:0000:8a2e:0370:7334",
      "2001:db8::1",
      "::1",
      "::",
      "::ffff:192.0.2.128",
    ]) {
      expect(v6.decode(valid)).toBe(valid);
    }
    for (const invalid of [
      "2001::85a3::7334",
      "2001:db8:85a3:0:0:8a2e:370:7334:1",
      "fe80::1%eth0",
      "12345::1",
      ":1",
      "192.0.2.1::", // 内嵌 IPv4 绝不可出现在尾部 :: 之前
      "2001:db8:192.0.2.1::",
    ]) {
      expect(v6.safeDecode(invalid)).toMatchObject({
        ok: false,
        issues: [{ code: "format.ipv6" }],
      });
      expect(v6.safeEncode(invalid)).toMatchObject({
        ok: false,
        issues: [{ code: "format.ipv6" }],
      });
    }
  });

  test("isoDate 与 isoTime 复用公历时间原子精确校验闰年与日内时钟边界", () => {
    const DateStr = isoDate();
    expect(DateStr.decode("2024-02-29")).toBe("2024-02-29");
    for (const invalid of ["2026-02-29", "1900-02-29", "2026-13-01", "2026-04-31", "2026/01/01"]) {
      expect(DateStr.safeDecode(invalid)).toMatchObject({
        ok: false,
        issues: [{ code: "format.iso_date" }],
      });
    }

    const TimeStr = isoTime();
    expect(TimeStr.decode("23:59:59.125")).toBe("23:59:59.125");
    for (const invalid of ["24:00:00", "12:60:00", "12:00:60", "9:00:00", "12:30:00Z"]) {
      expect(TimeStr.safeDecode(invalid)).toMatchObject({
        ok: false,
        issues: [{ code: "format.iso_time" }],
      });
    }
  });

  test("jsonString 与 jsonOf 收敛至严格 JsonValue 契约：双端归一 -0 → 0、递归定位不可序列化路径并透传 getter 异常", () => {
    const RawJson = jsonString();
    expectTypeOf<InferValue<typeof RawJson>>().toEqualTypeOf<JsonValue>();

    expect(RawJson.decode('{"ok":true,"zero":-0,"arr":[-0]}')).toStrictEqual({
      ok: true,
      zero: 0,
      arr: [0],
    });
    const decodedZero = RawJson.decode("-0");
    expect(Object.is(decodedZero, 0)).toBe(true);
    expect(RawJson.encode(-0)).toBe("0");
    expect(RawJson.encode({ ok: true })).toBe('{"ok":true}');

    expect(RawJson.safeDecode("{bad")).toMatchObject({
      ok: false,
      issues: [{ code: "format.json" }],
    });

    // 编码端严格拒绝 NaN、Infinity、undefined、Map、Date、稀疏数组与循环引用，精确给出相对路径
    expect(
      RawJson.safeDump({
        badNum: Number.NaN,
        inf: Number.POSITIVE_INFINITY,
        undef: undefined,
        list: [1, undefined, new Map()],
      }),
    ).toMatchObject({
      ok: false,
      issues: [
        { path: ["badNum"], code: "json.unserializable" },
        { path: ["inf"], code: "json.unserializable" },
        { path: ["undef"], code: "json.unserializable" },
        { path: ["list", 1], code: "json.unserializable" },
        { path: ["list", 2], code: "json.unserializable" },
      ],
    });

    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    expect(RawJson.safeDump(circular)).toMatchObject({
      ok: false,
      issues: [{ path: ["self"], code: "json.unserializable" }],
    });

    // 非循环共享子对象（DAG）正常编码，而 Array 子类与不可枚举 toJSON 伪装严格拒绝
    const sharedLeaf = { ok: 1 };
    expect(RawJson.encode({ left: sharedLeaf, right: sharedLeaf })).toBe(
      '{"left":{"ok":1},"right":{"ok":1}}',
    );
    class SubArray extends Array<number> {}
    expect(RawJson.safeDump(SubArray.from([1, 2])).ok).toBe(false);
    const disguisedToJson = Object.defineProperty({ a: 1 }, "toJSON", { value: () => "x" });
    expect(RawJson.safeDump(disguisedToJson).ok).toBe(false);
    expect(email().decode("OPS@EXAMPLE.XN--FIQS8S")).toBe("OPS@EXAMPLE.XN--FIQS8S");

    // 对象属性 getter 抛出的真实业务异常原样向外传播，不被伪装成 json.unserializable
    const dbBoom = new Error("DB connection lost");
    const brokenGetterObj = {
      get data(): string {
        throw dbBoom;
      },
    };
    expect(() => RawJson.safeDump(brokenGetterObj)).toThrow(dbBoom);

    const EventPayload = Model.define({
      alias: Alias.snakeCase,
      fields: {
        eventId: uuid(),
        targetUrl: url().https(),
        note: string().optional(),
      },
    });

    const EventJson = jsonOf(EventPayload);
    expectTypeOf<InferValue<typeof EventJson>>().toEqualTypeOf<{
      readonly eventId: string;
      readonly targetUrl: string;
      readonly note?: string | undefined;
    }>();
    expectTypeOf<InferEncoded<typeof EventJson>>().toEqualTypeOf<string>();

    const parsed = EventJson.parse(
      '{"event_id":"550E8400-E29B-41D4-A716-446655440000","target_url":"https://modvia.dev"}',
    );
    expect(parsed).toStrictEqual({
      eventId: "550e8400-e29b-41d4-a716-446655440000",
      targetUrl: "https://modvia.dev",
    });
    expect(EventJson.encode(parsed)).toBe(
      '{"event_id":"550e8400-e29b-41d4-a716-446655440000","target_url":"https://modvia.dev"}',
    );

    const NonEmptyTagsJson = jsonOf(arrayOf(string())).nonEmpty();
    expect(NonEmptyTagsJson.decode('["a"]')).toStrictEqual(["a"]);
    expect(NonEmptyTagsJson.safeDecode("[]")).toMatchObject({
      ok: false,
      issues: [{ code: "array.min_length" }],
    });

    const PortJson = jsonOf(int()).positive().max(65535);
    expect(PortJson.decode("8080")).toBe(8080);
    expect(PortJson.encode(8080)).toBe("8080");
    expect("fromString" in int()).toBe(true);
    expect("fromString" in int().fromString()).toBe(false);
    expect("fromString" in PortJson).toBe(false);

    const CheckedEventJson = jsonOf(EventPayload).check((data, ctx) => {
      if (!data.note) {
        ctx.issue({ code: "event.missing_note", message: "Note required", path: ["targetUrl"] });
      }
    });
    expect(
      CheckedEventJson.safeDecode(
        '{"event_id":"550e8400-e29b-41d4-a716-446655440000","target_url":"https://modvia.dev"}',
      ),
    ).toMatchObject({
      ok: false,
      issues: [{ path: ["target_url"], code: "event.missing_note" }],
    });
    expect(
      CheckedEventJson.safeEncode({
        eventId: "550e8400-e29b-41d4-a716-446655440000",
        targetUrl: "https://modvia.dev",
      }),
    ).toMatchObject({
      ok: false,
      issues: [{ path: ["targetUrl"], code: "event.missing_note" }],
    });
  });
});
