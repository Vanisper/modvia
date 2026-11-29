import { Alias, Codec, Model, string, type InferData, type InferDTO } from "modvia";
import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import { z } from "zod";
import * as zMini from "zod/mini";
import { zodCodec } from "../src/index.ts";

describe("@modvia/zod — zodCodec", () => {
  test("将对称 Zod 标量与对象规则桥接为双向 Codec，保留嵌套路径、结构化 params、description 与 JSON Schema 元数据", () => {
    const Email = zodCodec(z.email().describe("Primary contact email"));
    const descriptor = Codec.inspect(Email);
    expect(descriptor).toMatchObject({
      kind: "custom",
      format: "zod",
      description: "Primary contact email",
      encodedSchema: { type: "string", format: "email" },
      decodedSchema: { type: "string", format: "email" },
    });

    expect(Email.decode("user@example.com")).toBe("user@example.com");
    expect(Email.encode("user@example.com")).toBe("user@example.com");
    expect(Email.parse("user@example.com")).toBe("user@example.com");
    expect(Email.dump("user@example.com")).toBe("user@example.com");
    expect(Email.safeDecode("not-an-email")).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "zod.invalid_format", params: { format: "email" } }],
    });
    expect(Email.safeParse(123)).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "zod.invalid_type", params: { expected: "string" } }],
    });
    expect(Email.safeDump(123)).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "zod.invalid_type", params: { expected: "string" } }],
    });

    const Contact = Model.define({
      alias: Alias.snakeCase,
      fields: {
        primaryEmail: Email,
        backupEmails: zodCodec(z.array(z.email()).min(1)).optional(),
      },
    });

    const valid = Contact.decode({
      primary_email: "a@example.com",
      backup_emails: ["b@example.com"],
    });
    expect(valid).toStrictEqual({
      primaryEmail: "a@example.com",
      backupEmails: ["b@example.com"],
    });
    expect(Contact.encode(valid)).toStrictEqual({
      primary_email: "a@example.com",
      backup_emails: ["b@example.com"],
    });

    const failure = Contact.safeDecode({
      primary_email: "bad",
      backup_emails: ["ok@example.com", "wrong"],
    });
    expect(failure).toMatchObject({
      ok: false,
      issues: [
        { path: ["primary_email"], code: "zod.invalid_format" },
        { path: ["backup_emails", 1], code: "zod.invalid_format" },
      ],
    });

    const encodeFailure = Contact.safeEncode({
      primaryEmail: "bad",
      backupEmails: ["ok@example.com", "wrong"],
    });
    expect(encodeFailure).toMatchObject({
      ok: false,
      issues: [
        { path: ["primaryEmail"], code: "zod.invalid_format" },
        { path: ["backupEmails", 1], code: "zod.invalid_format" },
      ],
    });
  });

  test("原生支持 Zod v4 双向 z.codec、双端 -0 → 0 规范化与 Modvia 模型属性修饰", () => {
    const BigIntFromString = zodCodec(
      z.codec(z.string().regex(/^-?\d+$/), z.bigint(), {
        decode: (raw) => BigInt(raw),
        encode: (val) => val.toString(),
      }),
    );

    const LedgerEntry = Model.define({
      alias: Alias.snakeCase,
      fields: {
        entryId: string(),
        amountFen: BigIntFromString.default(0n),
        enabled: zodCodec(z.stringbool()).default(false),
      },
    });

    type EntryData = InferData<typeof LedgerEntry>;
    type EntryDTO = InferDTO<typeof LedgerEntry>;

    expectTypeOf<EntryData>().toEqualTypeOf<{
      readonly entryId: string;
      readonly amountFen: bigint;
      readonly enabled: boolean;
    }>();
    expectTypeOf<EntryDTO>().toMatchTypeOf<{
      entry_id: string;
      amount_fen?: string | undefined;
      enabled?: string | undefined;
    }>();

    const decoded = LedgerEntry.decode({
      entry_id: "e-1",
      amount_fen: "9007199254740993",
      enabled: "YES",
    });
    expect(decoded).toStrictEqual({
      entryId: "e-1",
      amountFen: 9007199254740993n,
      enabled: true,
    });
    expect(LedgerEntry.encode(decoded)).toStrictEqual({
      entry_id: "e-1",
      amount_fen: "9007199254740993",
      enabled: "true",
    });

    expect(LedgerEntry.decode({ entry_id: "e-2" })).toStrictEqual({
      entryId: "e-2",
      amountFen: 0n,
      enabled: false,
    });

    // 双端 -0 规范化为 +0（含 z.readonly 冻结对象）
    const Num = zodCodec(z.number());
    expect(Object.is(Num.decode(-0), 0)).toBe(true);
    expect(Object.is(Num.encode(-0), 0)).toBe(true);

    const FrozenPoint = zodCodec(z.readonly(z.object({ x: z.number() })));
    const decodedPoint = FrozenPoint.decode({ x: -0 });
    expect(Object.is(decodedPoint.x, 0)).toBe(true);
    expect(Object.isFrozen(decodedPoint)).toBe(true);

    // Map、Set 与含 Symbol 自有属性的对象在 -0 → 0 归一时完整保留容器与符号属性
    const MapNum = zodCodec(z.map(z.string(), z.number()));
    expect(Object.is(MapNum.decode(new Map([["k", -0]])).get("k"), 0)).toBe(true);
    const SetPoint = zodCodec(z.set(z.object({ x: z.number() })));
    const setVal = [...SetPoint.decode(new Set([{ x: -0 }]))][0]!;
    expect(Object.is(setVal.x, 0)).toBe(true);
    const sym = Symbol("tag");
    const SymObj = zodCodec(z.object({ x: z.number(), [sym]: z.string() }));
    const symDecoded = SymObj.decode({ x: -0, [sym]: "kept" });
    expect(Object.is(symDecoded.x, 0)).toBe(true);
    expect(symDecoded[sym]).toBe("kept");

    // bigint 字面量数组与自定义 refine params 完整保留在冻结的 issue.params 中
    const BigLit = zodCodec(z.literal([1n, 2n]));
    expect(BigLit.safeDecode(3n as never)).toMatchObject({
      ok: false,
      issues: [{ params: { values: [1n, 2n] } }],
    });
    const CustomParamStr = zodCodec(
      z.string().refine((s) => s.length <= 2, { message: "too long", params: { maxChars: 2 } }),
    );
    expect(CustomParamStr.safeDecode("abcd")).toMatchObject({
      ok: false,
      issues: [{ code: "zod.custom", params: { params: { maxChars: 2 } } }],
    });
  });

  test("兼容轻量级 zod/mini 构造的校验规则并读取 globalRegistry 描述元数据", () => {
    const MiniUuid = zodCodec(zMini.uuid().check(zMini.describe("Mini UUID identifier")));
    const sample = "550e8400-e29b-41d4-a716-446655440000";
    expect(Codec.inspect(MiniUuid)).toMatchObject({
      kind: "custom",
      format: "zod",
      description: "Mini UUID identifier",
    });
    expect(MiniUuid.decode(sample)).toBe(sample);
    expect(MiniUuid.safeDecode("bad-uuid")).toMatchObject({
      ok: false,
      issues: [{ code: "zod.invalid_format" }],
    });
  });

  test("定义期与运行期全面拦截不可逆 transform、隐式 coerce、内层 default/prefault、catch、lazy 包装、checks 子规则与异步精化", () => {
    const coerced = z.coerce.number();
    // @ts-expect-error 顶层隐式 unknown 强转（z.coerce.*）在编译期与定义期均被拦截
    expect(() => zodCodec(coerced)).toThrow(TypeError);

    const preprocessed = z.preprocess((val) => String(val), z.string());
    // @ts-expect-error z.preprocess 顶层隐式输入 unknown 强转在编译期与定义期均被拦截
    expect(() => zodCodec(preprocessed)).toThrow(TypeError);

    // 显式对称 z.unknown() 正常放行
    const passthroughUnknown = zodCodec(z.unknown());
    expect(passthroughUnknown.decode({ a: 1 })).toStrictEqual({ a: 1 });

    // 单向 transform、吞错 catch、破坏收敛律的内层 default / prefault 均在定义期抛 TypeError
    expect(() => zodCodec(z.string().transform((s) => s.length))).toThrow(TypeError);
    expect(() => zodCodec(z.string().catch("fallback"))).toThrow(TypeError);
    expect(() => zodCodec(z.string().default("fallback"))).toThrow(TypeError);
    expect(() => zodCodec(z.string().prefault("fallback"))).toThrow(TypeError);

    // 嵌套在对象、联合、z.lazy 与 z.property check 内部的不可逆节点同样在定义期被穿透拦截
    expect(() =>
      zodCodec(
        z.object({
          count: z.string().transform((s) => Number(s)),
        }),
      ),
    ).toThrow(TypeError);

    expect(() => zodCodec(z.union([z.string(), z.number().transform((n) => String(n))]))).toThrow(
      TypeError,
    );

    expect(() => zodCodec(z.lazy(() => z.coerce.number() as z.ZodType<number, number>))).toThrow(
      TypeError,
    );

    // TDZ 延迟求值的 z.lazy 在重复调用时持续拦截不可逆 Schema，绝不因首次异常清空校验队列
    const DeferredBad = zodCodec(z.lazy(() => TdzCoerced));
    const TdzCoerced = z.coerce.number() as unknown as z.ZodType<number, number>;
    expect(() => DeferredBad.safeDecode("1" as never)).toThrow(TypeError);
    expect(() => DeferredBad.safeDecode("1" as never)).toThrow(TypeError);

    const hiddenSym = Symbol("hidden");
    expect(() =>
      zodCodec(z.object({ [hiddenSym]: z.string().transform((s) => s.length) })),
    ).toThrow(TypeError);

    expect(() =>
      zodCodec(
        z
          .object({ count: z.number() })
          .check(z.property("count", z.coerce.number() as z.ZodType<number, number>)),
      ),
    ).toThrow(TypeError);

    expect(() =>
      zodCodec(
        z
          .object({ count: z.number() })
          .check(z.properties({ count: z.coerce.number() as z.ZodType<number, number> })),
      ),
    ).toThrow(TypeError);

    // z.function() 与非 Zod 对象在定义期抛 TypeError
    expect(() => zodCodec(z.function() as never)).toThrow(TypeError);
    expect(() => zodCodec({} as never)).toThrow(TypeError);

    // 异步 refine 在执行期明确报 TypeError 拒绝
    const asyncRefined = zodCodec(z.string().refine(async (val) => val.length > 0, "async check"));
    expect(() => asyncRefined.safeDecode("hi")).toThrow(TypeError);
  });
});
