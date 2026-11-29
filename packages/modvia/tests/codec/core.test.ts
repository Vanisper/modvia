import { runInNewContext } from "node:vm";
import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import {
  Codec,
  Field,
  ValidationError,
  type Branded,
  type InferEncoded,
  type InferValue,
  type StandardSchemaV1,
} from "../../src/codec.ts";
import {
  arrayOf,
  int,
  isoDateTime,
  literal,
  Model,
  number,
  recordOf,
  string,
  unknown,
  type ArrayCodec,
} from "../../src/index.ts";

const customIntCodec = Codec.define<number, string>({
  decode(input, context) {
    if (typeof input !== "string" || !/^-?\d+$/.test(input)) {
      return context.fail("number.integer_string", "Expected an integer string");
    }
    const parsed = Number(input);
    if (!Number.isSafeInteger(parsed)) {
      return context.fail("number.safe_integer", "Expected a safe integer");
    }
    return parsed === 0 ? 0 : parsed;
  },
  encode(value, context) {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      return context.fail("number.safe_integer", "Expected a safe integer");
    }
    return String(value === 0 ? 0 : value);
  },
});

describe("codec kernel", () => {
  test("2×2 执行矩阵：decode/encode 约束编译期契约，parse/dump 面向 unknown 动态边界", () => {
    const okDecoded = customIntCodec.safeDecode("42");
    expect(okDecoded).toStrictEqual({ ok: true, value: 42 });
    expect(Object.isFrozen(okDecoded)).toBe(true);

    const badDecoded = customIntCodec.safeDecode("abc");
    expect(badDecoded.ok).toBe(false);
    if (badDecoded.ok) throw new Error("Expected failure");
    expect(badDecoded.issues).toStrictEqual([
      { path: [], code: "number.integer_string", message: "Expected an integer string" },
    ]);
    expect(Object.isFrozen(badDecoded.issues)).toBe(true);
    expect(Object.isFrozen(badDecoded.issues[0]?.path)).toBe(true);

    expect(customIntCodec.safeEncode(42)).toStrictEqual({ ok: true, value: "42" });
    const badEncoded = customIntCodec.safeEncode(Number.NaN);
    expect(badEncoded).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "number.safe_integer" }],
    });

    // @ts-expect-error decode 编译期拒绝非 Encoded 类型
    expect(customIntCodec.safeDecode(42).ok).toBe(false);
    // @ts-expect-error encode 编译期拒绝非 T 类型
    expect(customIntCodec.safeEncode("42").ok).toBe(false);

    const rawIn: unknown = "42";
    const rawOut: unknown = 42;
    expect(customIntCodec.parse(rawIn)).toBe(42);
    expect(customIntCodec.dump(rawOut)).toBe("42");
    expect(customIntCodec.safeParse(null)).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "number.integer_string" }],
    });
    expect(customIntCodec.safeDump(null)).toMatchObject({
      ok: false,
      issues: [{ path: [], code: "number.safe_integer" }],
    });
    expect(() => customIntCodec.parse({})).toThrow(ValidationError);
    expect(() => customIntCodec.dump({})).toThrow(ValidationError);

    expectTypeOf<InferValue<typeof customIntCodec>>().toEqualTypeOf<number>();
    expectTypeOf<InferEncoded<typeof customIntCodec>>().toEqualTypeOf<string>();
  });

  test("ValidationError 要求非空问题数组，并支持跨上下文安全识别", () => {
    const matrix = arrayOf(arrayOf(customIntCodec));
    let caught: unknown;
    try {
      matrix.decode([["1"], ["bad"]]);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ValidationError);
    expect(ValidationError.is(caught)).toBe(true);
    if (!ValidationError.is(caught)) throw new Error("Expected ValidationError");
    expect(caught.message).toBe("[1][0]: Expected an integer string");

    expect(() => new ValidationError([])).toThrow(RangeError);

    const foreignValid = runInNewContext(
      `({ [Symbol.for("modvia.ValidationError")]: true, issues: [{ path: [], code: "x", message: "m" }] })`,
    );
    const foreignEmpty = runInNewContext(
      `({ [Symbol.for("modvia.ValidationError")]: true, issues: [] })`,
    );
    const foreignMalformed = runInNewContext(`({ [Symbol.for("modvia.ValidationError")]: true })`);

    expect(ValidationError.is(foreignValid)).toBe(true);
    expect(ValidationError.is(foreignEmpty)).toBe(false);
    expect(ValidationError.is(foreignMalformed)).toBe(false);
    expect(ValidationError.is(new Error("plain"))).toBe(false);
    expect(ValidationError.is(null)).toBe(false);
  });

  test("自定义 Codec 中的非校验异常原样向外传播", () => {
    const boom = new Error("storage unavailable");
    const broken = Codec.define<string, string>({
      decode() {
        throw boom;
      },
      encode(value) {
        return String(value);
      },
    });

    expect(() => broken.safeDecode("x")).toThrow(boom);
    expect(() => broken.decode("x")).toThrow(boom);
  });

  test("or 支持多有限字面量、链式扁平化及 -0 → 0 统一匹配，且不误合并自定义 descriptor", () => {
    const base = isoDateTime();
    const multi = base.or(0, false).nullable();

    for (const sentinel of [0, false, null] as const) {
      expect(multi.decode(sentinel)).toBe(sentinel);
      expect(multi.encode(sentinel)).toBe(sentinel);
    }
    expect(Object.is(multi.decode(-0), 0)).toBe(true);
    expect(Object.is(multi.encode(-0), 0)).toBe(true);

    const stamp = "2026-01-01T00:00:00.000Z";
    const date = new Date(stamp);
    expect(base.decode(stamp)).toEqual(date);
    expect(multi.decode("2026-01-01T00:00:00Z")).toEqual(date);
    expect(multi.encode(date)).toBe(stamp);

    expectTypeOf<InferValue<typeof multi>>().toEqualTypeOf<Date | 0 | false | null>();
    expectTypeOf<InferEncoded<typeof multi>>().toEqualTypeOf<string | 0 | false | null>();

    // 自定义 Codec 声明 descriptor: { kind: "or" } 后调用 .or() 不会丢失自定义逻辑
    const CustomOrDesc = Codec.define<string, string>({
      decode: (v, ctx) => (v === "ok" ? "custom-ok" : ctx.fail("custom.err", "bad")),
      encode: (v) => (v === "custom-ok" ? "ok" : String(v)),
      descriptor: { kind: "or", base: string(), literals: ["a"] },
    }).or(null);
    expect(CustomOrDesc.decode("ok")).toBe("custom-ok");
    expect(CustomOrDesc.decode(null)).toBeNull();
  });

  test("or 在定义期严格拒绝空参数、undefined、NaN、±Infinity 与非标量值", () => {
    const base = number();
    expect(base.or("auto", "inherit").decode("inherit")).toBe("inherit");
    expect(() =>
      Reflect.apply(Reflect.get(base, "or") as (...args: unknown[]) => unknown, base, []),
    ).toThrow(RangeError);
    for (const nonFinite of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => base.or(nonFinite)).toThrow(RangeError);
    }
    for (const invalid of [undefined, {}, [], string(), 1n, Symbol()]) {
      expect(() => base.or(invalid as never)).toThrow(TypeError);
    }
  });

  test("原生兼容 StandardSchemaV1 接口与输入输出类型推导", () => {
    function acceptStandard<I, O>(schema: StandardSchemaV1<I, O>) {
      return schema["~standard"];
    }

    const standard = acceptStandard(customIntCodec);
    expect(standard.version).toBe(1);
    expect(standard.vendor).toBe("modvia");
    expect(standard.validate("18")).toStrictEqual({ value: 18 });
    expect(standard.validate("nope")).toMatchObject({
      issues: [{ path: [], message: "Expected an integer string" }],
    });

    type Types = NonNullable<(typeof customIntCodec)["~standard"]["types"]>;
    expectTypeOf<Types["input"]>().toEqualTypeOf<string>();
    expectTypeOf<Types["output"]>().toEqualTypeOf<number>();
  });

  test("arrayOf 仅接受标准值级 Codec，拒绝裸对象与带属性修饰的 Field", () => {
    const aliasedField = string().alias("item_code").optional();
    expect(Field.is(aliasedField)).toBe(true);
    expect(arrayOf(aliasedField.codec).decode(["a"])).toStrictEqual(["a"]);

    // @ts-expect-error Field 携带对象属性修饰，不能直接作为数组元素 Codec
    expect(() => arrayOf(string().optional())).toThrow(TypeError);
    // @ts-expect-error Field 携带外部键别名，不能直接作为数组元素 Codec
    expect(() => arrayOf(string().alias("code"))).toThrow(TypeError);
    // @ts-expect-error 裸对象不满足标准 Codec 协议
    expect(() => arrayOf({ decode: String, encode: String })).toThrow(TypeError);

    expectTypeOf(arrayOf(string())).toEqualTypeOf<ArrayCodec<string>>();
  });

  test("brand 在解码端附加编译期名义类型、保留空值联合分支，且对无扩展实例零额外分配", () => {
    const base = string().trim().nonEmpty();
    const UserId = base.brand<"UserId">();
    const OrderId = base.brand<"OrderId">();

    expect(UserId).toBe(base);

    const uid = UserId.decode("  u-1  ");
    expect(uid).toBe("u-1");
    expect(UserId.encode(uid)).toBe("u-1");

    expectTypeOf(uid).toEqualTypeOf<Branded<string, "UserId">>();
    expectTypeOf<InferEncoded<typeof UserId>>().toEqualTypeOf<string>();

    function acceptUserId(id: Branded<string, "UserId">): string {
      return id;
    }
    acceptUserId(uid);
    const oid = OrderId.decode("o-1");
    // @ts-expect-error 不同品牌名义类型不可混用
    acceptUserId(oid);
    // @ts-expect-error 裸 string 不可直接传入品牌参数
    acceptUserId("u-1");

    // 可空品牌保留 null 分支且双向对称
    const NullableId = string().nullable().brand<"Id">();
    expect(NullableId.decode(null)).toBeNull();
    expect(NullableId.encode(null)).toBeNull();
  });

  test("Codec.inspect 与 .describe 公开只读结构描述符，深拷贝冻结用户自定义描述符", () => {
    const Username = string()
      .trim()
      .minLength(3)
      .maxLength(16)
      .pattern(/^[a-z0-9_]+$/)
      .describe("Unique handle")
      .normalize((s) => s.toLowerCase())
      .refine((s) => !s.startsWith("_"), "user.leading_underscore", "No leading underscore")
      .brand<"Username">();

    const UsernameDescriptor = Codec.inspect(Username);
    expect(UsernameDescriptor).toMatchObject({
      kind: "refined",
      refinements: [{ kind: "normalize" }, { kind: "refine", code: "user.leading_underscore" }],
    });
    if (UsernameDescriptor.kind !== "refined") throw new Error("Expected refined descriptor");
    expect(Codec.inspect(UsernameDescriptor.inner)).toStrictEqual({
      kind: "string",
      trim: true,
      minLength: 3,
      maxLength: 16,
      pattern: "^[a-z0-9_]+$",
      description: "Unique handle",
    });
    expect(Codec.inspect(Username.alias("user_name").optional())).toBe(Codec.inspect(Username));
    expect(Codec.inspect(int().min(0).max(10))).toStrictEqual({
      kind: "integer",
      min: 0,
      max: 10,
    });

    const NullableDate = isoDateTime().nullable().describe("Optional timestamp");
    expect(Codec.inspect(NullableDate)).toMatchObject({
      kind: "or",
      literals: [null],
      description: "Optional timestamp",
    });
    expect(Codec.inspect(string().or("auto").describe("Mode").or(null))).toMatchObject({
      kind: "or",
      literals: ["auto", null],
      description: "Mode",
    });

    const ItemA = Model.define({
      fields: { type: literal("a").alias("item_type"), val: Username },
    });
    const ItemB = Model.define({ fields: { type: literal("b").alias("item_type") } });
    const DerivedA = ItemA.describe("Variant A").withFactory((d) => ({ ...d, extra: true }));
    expect(Codec.inspect(DerivedA)).toStrictEqual({
      kind: "model",
      fields: ItemA.fields,
      strict: false,
      description: "Variant A",
    });

    const Poly = Model.union("type", [DerivedA, ItemB]);
    expect(Codec.inspect(Poly)).toMatchObject({
      kind: "taggedUnion",
      discriminator: "type",
      externalKey: "item_type",
    });

    expect(Codec.inspect(DerivedA.nullable())).toStrictEqual({
      kind: "or",
      base: DerivedA,
      literals: [null],
    });

    const trimmed = string().trim();
    const trimmedPort = Codec.inspect(trimmed.pipe(int().fromString()));
    if (trimmedPort.kind !== "pipe") throw new Error("Expected pipe descriptor");
    expect(Codec.inspect(trimmedPort.first)).toMatchObject({ kind: "pipe", first: trimmed });
    expect(Codec.inspect(trimmedPort.second)).toStrictEqual({ kind: "integer" });

    const mutableEncodedSchema = { type: "string", nested: { format: "decimal" } };
    const CustomDecimal = Codec.define<number, string>({
      decode: (v) => Number(v),
      encode: (v) => String(v),
      descriptor: {
        kind: "custom",
        format: "decimal",
        description: "Base-10 decimal string",
        encodedSchema: mutableEncodedSchema,
      },
    });
    // 调用者原始输入对象不被原地冻结，而 Codec 内部描述符已深拷贝冻结隔离
    expect(Object.isFrozen(mutableEncodedSchema)).toBe(false);
    mutableEncodedSchema.nested.format = "mutated";
    const inspectedCustom = Codec.inspect(CustomDecimal);
    if (inspectedCustom.kind !== "custom") throw new Error("Expected custom");
    expect(inspectedCustom.encodedSchema).toStrictEqual({
      type: "string",
      nested: { format: "decimal" },
    });
    expect(Object.isFrozen(inspectedCustom.encodedSchema?.nested)).toBe(true);

    // @ts-expect-error describe 必须传入字符串
    expect(() => string().describe(123)).toThrow(TypeError);
  });

  test("Codec.define 状态化定义支持 ctx.state、增量补丁、Object.prototype 保留字与 Symbol 键拦截", () => {
    interface DecimalState {
      readonly scale: number;
      readonly min?: number | undefined;
    }

    const decimal = Codec.define({
      state: { scale: 2 } as DecimalState,
      validate(state) {
        if (!Number.isSafeInteger(state.scale) || state.scale < 0 || state.scale > 8) {
          throw new RangeError("scale must be an integer between 0 and 8");
        }
      },
      decode(input, ctx) {
        expect(Object.isFrozen(ctx.state)).toBe(true);
        if (typeof input !== "string" || !/^-?\d+(?:\.\d+)?$/.test(input)) {
          return ctx.fail("format.decimal", "Expected decimal string");
        }
        const parsed = Number(Number(input).toFixed(ctx.state.scale));
        if (ctx.state.min !== undefined && parsed < ctx.state.min) {
          return ctx.fail("number.min", `Expected >= ${ctx.state.min}`);
        }
        return Object.is(parsed, -0) ? 0 : parsed;
      },
      encode(input, ctx) {
        if (typeof input !== "number" || !Number.isFinite(input)) {
          return ctx.fail("type.number", "Expected finite number");
        }
        if (ctx.state.min !== undefined && input < ctx.state.min) {
          return ctx.fail("number.min", `Expected >= ${ctx.state.min}`);
        }
        return input.toFixed(ctx.state.scale);
      },
      descriptor: (state) => ({
        kind: "custom",
        format: "decimal",
        encodedSchema: { type: "string" },
        decodedSchema: {
          type: "number",
          ...(state.min !== undefined ? { minimum: state.min } : {}),
        },
      }),
      methods: {
        scale: (scale: number) => ({ scale }),
        min: (min: number) => ({ min }),
        nonNegative: () => ({ min: 0 }),
        raiseMin: (floor: number) => (prev) => ({
          min: prev.min === undefined ? floor : Math.max(prev.min, floor),
        }),
      },
    });

    const Price = decimal.describe("Unit price").nonNegative().raiseMin(5).scale(3);
    expect(decimal.encode(1.5)).toBe("1.50");
    expect(Price.decode("12.3456")).toBe(12.346);
    expect(Price.encode(12.346)).toBe("12.346");
    expect(Price.safeDecode("4.99")).toMatchObject({
      ok: false,
      issues: [{ code: "number.min" }],
    });
    expect(Codec.inspect(Price)).toStrictEqual({
      kind: "custom",
      format: "decimal",
      description: "Unit price",
      encodedSchema: { type: "string" },
      decodedSchema: { type: "number", minimum: 5 },
    });

    expect(() => decimal.scale(-1)).toThrow(RangeError);
    expect(() => decimal.scale(12)).toThrow(RangeError);

    const RefinedPrice = Price.refine((v) => v < 1000, "price.cap", "Too expensive");
    expectTypeOf(RefinedPrice).toEqualTypeOf<Codec<number, string>>();
    expect("scale" in RefinedPrice).toBe(false);

    for (const reserved of ["decode", "toString", "valueOf", "hasOwnProperty"]) {
      expect(() =>
        Codec.define({
          state: { n: 1 },
          decode: (v) => Number(v),
          encode: (v) => Number(v),
          methods: { [reserved]: () => ({ n: 2 }) } as never,
        }),
      ).toThrow(RangeError);
    }

    const sym = Symbol("custom");
    expect(() =>
      Codec.define({
        state: { n: 1 },
        decode: (v) => v,
        encode: (v) => v,
        methods: { [sym]: () => ({ n: 2 }) } as never,
      }),
    ).toThrow(TypeError);

    expect(() =>
      Codec.define({
        state: { n: 1 },
        decode: (v) => v,
        encode: (v) => v,
        descriptor: (() => null) as never,
        methods: {},
      }),
    ).toThrow(TypeError);

    expect(() => Reflect.apply(Codec.define, undefined, [null])).toThrow(TypeError);
    expect(() => Reflect.apply(Codec.define, undefined, [{}])).toThrow(TypeError);
    const nonPlainState = new Date(0);
    expect(() =>
      Codec.define({
        state: nonPlainState,
        decode: (v) => v,
        encode: (v) => v,
        methods: {},
      }),
    ).toThrow(TypeError);
    expect(Object.isFrozen(nonPlainState)).toBe(false);
  });

  test("每次顶层调用独占收集器与 Failed 标记，彻底隔离跨调用泄漏与原型污染", () => {
    let leakedMarker: unknown;
    Codec.define({
      decode: (_input, ctx) => (leakedMarker = ctx.issue({ code: "x.err", message: "m" })),
      encode: (x) => x,
    }).safeParse("init");

    // 泄露的旧 Failed 标记作为外部业务数据传入时不会被误判为当前调用失败，也不会被容器吞没
    expect(unknown().safeParse(leakedMarker)).toStrictEqual({ ok: true, value: leakedMarker });
    const PassThrough = Codec.define({ decode: (x) => x, encode: (x) => x });
    expect(PassThrough.safeParse(leakedMarker)).toStrictEqual({ ok: true, value: leakedMarker });
    expect(arrayOf(PassThrough).safeParse(["a", leakedMarker, "b"])).toStrictEqual({
      ok: true,
      value: ["a", leakedMarker, "b"],
    });
    expect(recordOf(PassThrough).safeParse({ a: 1, b: leakedMarker })).toStrictEqual({
      ok: true,
      value: { a: 1, b: leakedMarker },
    });

    // issue.params 安全定义 ["__proto__"] 并递归深冻结嵌套对象
    const nestedMeta = { inner: { count: 1 } };
    const ProtoParamCodec = Codec.define<string, string>({
      decode(_input, ctx) {
        return ctx.issue({
          code: "custom.proto",
          message: "proto check",
          params: { ["__proto__"]: { safe: true }, meta: nestedMeta },
        });
      },
      encode: (x) => String(x),
    });
    const protoFail = ProtoParamCodec.safeParse("x");
    if (protoFail.ok) throw new Error("Expected failure");
    const params = protoFail.issues[0]?.params;
    expect(Object.getPrototypeOf(params)).toBe(Object.prototype);
    expect(Object.hasOwn(params!, "__proto__")).toBe(true);
    expect(Object.isFrozen((params!.meta as { inner: object }).inner)).toBe(true);
    nestedMeta.inner.count = 999;
    expect((params!.meta as { inner: { count: number } }).inner.count).toBe(1);

    const InnerPositive = Codec.define({
      state: { min: 1 },
      decode(input, ctx): number {
        if (typeof input !== "number" || input < ctx.state.min) {
          ctx.issue({ code: "inner.min", message: "too small" });
        }
        return Number(input);
      },
      encode: (input) => Number(input),
      methods: {},
    });

    const ReentrantOuter = Codec.define({
      state: { bonus: 10 },
      decode(input, ctx): number {
        const rejected = InnerPositive.safeParse(0);
        expect(rejected.ok).toBe(false);
        const accepted = InnerPositive.parse(5);
        if (typeof input !== "number") {
          ctx.issue({ path: ["payload"], code: "outer.type", message: "expected number" });
          return 0;
        }
        if (input === -999) {
          throw new Error("fatal-custom-bug");
        }
        return input + accepted + ctx.state.bonus;
      },
      encode: (input) => Number(input) - 15,
      methods: {},
    });

    const Container = arrayOf(ReentrantOuter);
    expect(Container.parse([2])).toEqual([17]);
    expect(Container.safeParse(["bad"])).toEqual({
      ok: false,
      issues: [{ path: [0, "payload"], code: "outer.type", message: "expected number" }],
    });
    expect(() => Container.parse(["bad-before-crash", -999])).toThrow("fatal-custom-bug");
    expect(() => Container.safeParse(["bad-before-crash", -999])).toThrow("fatal-custom-bug");
    expect(Container.safeParse(["after-crash"])).toEqual({
      ok: false,
      issues: [{ path: [0, "payload"], code: "outer.type", message: "expected number" }],
    });

    let leakedCheckCtx: Parameters<Parameters<typeof InnerPositive.check>[0]>[1] | undefined;
    const CheckedInner = InnerPositive.check((_val, ctx) => {
      leakedCheckCtx = ctx;
    });
    expect(CheckedInner.parse(5)).toBe(5);
    expect(() => leakedCheckCtx?.issue({ code: "stale.check", message: "late" })).toThrow(Error);
  });
});
