import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import {
  Codec,
  type CodecRefinement,
  type InferEncoded,
  type InferValue,
  type IssueCode,
} from "../../src/codec.ts";
import { arrayOf, int, isoDateTime, literal, Model, number, string } from "../../src/index.ts";

const customIntCodec = Codec.define<number, string>({
  decode(input, context) {
    if (typeof input !== "string" || !/^-?\d+$/.test(input)) {
      return context.fail("number.integer_string", "Expected an integer string");
    }
    return Number(input);
  },
  encode(value, context) {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      return context.fail("number.safe_integer", "Expected a safe integer");
    }
    return String(value);
  },
});

describe("codec combinators", () => {
  test("check 在解码与编码两端按顺序执行对称业务约束", () => {
    const positiveEven = number()
      .check((value, context) => {
        if (value <= 0) context.fail("number.positive", "Expected a positive number");
      })
      .check((value, context) => {
        if (value % 2 !== 0) context.fail("number.even", "Expected an even number");
      });

    expect(positiveEven.decode(4)).toBe(4);
    expect(positiveEven.encode(4)).toBe(4);

    for (const [bad, code] of [
      [-2, "number.positive"],
      [3, "number.even"],
    ] as const) {
      expect(positiveEven.safeDecode(bad)).toMatchObject({ ok: false, issues: [{ code }] });
      expect(positiveEven.safeEncode(bad)).toMatchObject({ ok: false, issues: [{ code }] });
    }

    const afterEpoch = isoDateTime().check((date, context) => {
      if (date.getTime() < 0) context.fail("date.before_epoch", "Must be on or after 1970");
    });
    expect(afterEpoch.safeEncode(new Date(Number.NaN))).toMatchObject({
      ok: false,
      issues: [{ code: "type.date" }],
    });
    expect(afterEpoch.safeDecode("1969-12-31T23:59:59Z")).toMatchObject({
      ok: false,
      issues: [{ code: "date.before_epoch" }],
    });
    expect(afterEpoch.safeEncode(new Date(-1))).toMatchObject({
      ok: false,
      issues: [{ code: "date.before_epoch" }],
    });
  });

  test("check 支持通过 context.issue 非中断收集多条错误及相对子路径", () => {
    const Span = Model.define({
      fields: {
        min: number(),
        max: number(),
      },
    }).check((span, context) => {
      if (span.min < 0) {
        context.issue({ code: "span.negative_min", message: "min must be >= 0", path: ["min"] });
      }
      if (span.max < span.min) {
        context.issue({ code: "span.inverted", message: "max must be >= min", path: ["max"] });
      }
    });

    const failure = Span.safeDecode({ min: -5, max: -10 });
    expect(failure).toStrictEqual({
      ok: false,
      issues: [
        { path: ["min"], code: "span.negative_min", message: "min must be >= 0" },
        { path: ["max"], code: "span.inverted", message: "max must be >= min" },
      ],
    });
  });

  test("refine 支持布尔断言与 TypeScript 子类型收窄，强制要求稳定错误码", () => {
    const Positive = number().refine((n) => n > 0, "number.positive", "Expected > 0");
    expect(Positive.decode(3)).toBe(3);
    expect(Positive.safeDecode(0)).toMatchObject({
      ok: false,
      issues: [{ code: "number.positive", message: "Expected > 0" }],
    });
    expect(Positive.safeEncode(-1)).toMatchObject({
      ok: false,
      issues: [{ code: "number.positive" }],
    });

    const NonEmptyList = arrayOf(string()).refine(
      (items): items is [string, ...string[]] => items.length > 0,
      "array.non_empty",
      "At least one item required",
    );
    const decoded = NonEmptyList.decode(["first"]);
    expectTypeOf(decoded).toEqualTypeOf<[string, ...string[]]>();
    expectTypeOf<InferEncoded<typeof NonEmptyList>>().toEqualTypeOf<string[]>();
    expect(NonEmptyList.safeDecode([])).toMatchObject({
      ok: false,
      issues: [{ code: "array.non_empty" }],
    });

    expect(() => number().refine((n) => n > 0, "", "msg")).toThrow(TypeError);
  });

  test("refine 支持可选静态 params：定义期深冻结复用，双端透出结构化参数", () => {
    const allowed = ["admin", "editor"];
    const rawParams = { allowed, minRoleLevel: 2 };

    const AllowedRole = string().refine(
      (value): value is "admin" | "editor" => value === "admin" || value === "editor",
      "role.not_allowed",
      "Expected an allowed role",
      rawParams,
    );
    expectTypeOf<InferValue<typeof AllowedRole>>().toEqualTypeOf<"admin" | "editor">();
    expectTypeOf<InferEncoded<typeof AllowedRole>>().toEqualTypeOf<string>();

    allowed.push("guest");
    rawParams.minRoleLevel = 99;

    const decodeFail1 = AllowedRole.safeDecode("viewer");
    const decodeFail2 = AllowedRole.safeDecode("guest");
    const encodeFail = AllowedRole.safeEncode("viewer" as "admin");

    expect(decodeFail1).toStrictEqual({
      ok: false,
      issues: [
        {
          path: [],
          code: "role.not_allowed",
          message: "Expected an allowed role",
          params: { allowed: ["admin", "editor"], minRoleLevel: 2 },
        },
      ],
    });
    expect(encodeFail).toStrictEqual(decodeFail1);
    if (decodeFail1.ok || decodeFail2.ok || encodeFail.ok) throw new Error("Expected failure");
    expect(Object.isFrozen(decodeFail1.issues[0]?.params)).toBe(true);
    expect(Object.isFrozen(decodeFail1.issues[0]?.params?.allowed)).toBe(true);
    expect(decodeFail1.issues[0]?.params).toBe(decodeFail2.issues[0]?.params);
    expect(decodeFail1.issues[0]?.params).toBe(encodeFail.issues[0]?.params);

    const PlainRefine = int().refine((n) => n % 2 === 0, "number.even", "Expected even");
    const plainFail = PlainRefine.safeDecode(3);
    if (plainFail.ok) throw new Error("Expected failure");
    expect("params" in plainFail.issues[0]!).toBe(false);

    expect(() =>
      int().refine((n) => n > 0, "port.invalid", "Invalid", [] as unknown as Record<string, never>),
    ).toThrow(TypeError);

    type RefineStep = Extract<CodecRefinement, { readonly kind: "refine" }>;
    expectTypeOf<RefineStep["code"]>().toEqualTypeOf<IssueCode>();
  });

  test("normalize 与 refine / check 串联时编码端严格先规范化再执行守卫，严守出口闭环律", () => {
    const NonBlankMin3 = string()
      .normalize((s) => s.trim())
      .refine((s) => s.length >= 3, "custom.min3", "min 3");

    // "   " 裁剪后为 ""，编码端不能误按原始长度 3 放行写出无法解码的 ""
    expect(NonBlankMin3.safeEncode("   ")).toMatchObject({
      ok: false,
      issues: [{ code: "custom.min3" }],
    });
    expect(NonBlankMin3.encode("  abc  ")).toBe("abc");
    expect(NonBlankMin3.decode("  abc  ")).toBe("abc");

    const LowerAlpha = string()
      .normalize((s) => s.trim().toLowerCase())
      .check((s, ctx) => {
        if (!/^[a-z]+$/.test(s)) {
          ctx.issue({ code: "custom.lower_alpha", message: "Expected lower alpha" });
        }
      });
    expect(LowerAlpha.encode("  ABC  ")).toBe("abc");
    expect(LowerAlpha.decode("  ABC  ")).toBe("abc");
    expect(LowerAlpha.safeEncode("   ")).toMatchObject({
      ok: false,
      issues: [{ code: "custom.lower_alpha" }],
    });

    // 模型字段内禀规范化后再执行外层 Model.refine，防止空白字段穿透守卫
    const TrimmedUser = Model.define({
      fields: { name: string().trim() },
    }).refine((u) => u.name.length >= 3, "user.short_name", "Name too short");
    expect(TrimmedUser.safeEncode({ name: "   " })).toMatchObject({
      ok: false,
      issues: [{ code: "user.short_name" }],
    });
    expect(TrimmedUser.encode({ name: "  alice  " })).toStrictEqual({ name: "alice" });
  });

  test("check 与 or 混排遵循由内向外的包裹顺序", () => {
    const slugOrNull = string()
      .trim()
      .check((value, context) => {
        if (!/^[a-z0-9-]+$/.test(value)) {
          context.fail("string.slug", "Expected a lowercase slug");
        }
      })
      .nullable();

    expect(slugOrNull.decode("  hello-world  ")).toBe("hello-world");
    expect(slugOrNull.decode(null)).toBeNull();
    expect(slugOrNull.encode(null)).toBeNull();
    expect(slugOrNull.safeDecode("Bad Slug")).toMatchObject({
      ok: false,
      issues: [{ code: "string.slug" }],
    });
  });

  test("pipe 正向串联解码并逆向串联编码，支持方法链与顶层调用", () => {
    const trimmedPositiveInt = string()
      .trim()
      .pipe(customIntCodec)
      .check((value, context) => {
        if (value <= 0) context.fail("number.positive", "Expected > 0");
      });

    expect(trimmedPositiveInt.decode("  42  ")).toBe(42);
    expect(trimmedPositiveInt.encode(42)).toBe("42");
    expect(trimmedPositiveInt.safeDecode("  -5  ")).toMatchObject({
      ok: false,
      issues: [{ code: "number.positive" }],
    });
    expect(trimmedPositiveInt.safeEncode(-5)).toMatchObject({
      ok: false,
      issues: [{ code: "number.positive" }],
    });

    const topLevelPiped = Codec.pipe(string().trim(), customIntCodec);
    expect(topLevelPiped.decode(" 7 ")).toBe(7);
    expect(topLevelPiped.encode(7)).toBe("7");

    const TrimmedBoundedInt = string().trim().pipe(int().fromString()).positive().max(100);
    expect(TrimmedBoundedInt.decode("  42  ")).toBe(42);
    expect(TrimmedBoundedInt.encode(42)).toBe("42");
    expect(TrimmedBoundedInt.safeDecode("  0  ")).toMatchObject({
      ok: false,
      issues: [{ code: "integer.gt" }],
    });

    expectTypeOf(trimmedPositiveInt).toEqualTypeOf<Codec<number, string>>();
    // @ts-expect-error pipe 不接受带属性修饰的 Field
    expect(() => string().pipe(customIntCodec.optional())).toThrow(TypeError);
  });

  test("Codec.lazy 支持自引用递归模型而无需手写转发 Codec", () => {
    interface CategoryData {
      readonly id: string;
      readonly children: CategoryData[];
    }
    interface CategoryDTO {
      id: string;
      children: CategoryDTO[];
    }

    const Category: Model<CategoryData, CategoryDTO> = Model.define({
      fields: {
        id: string().trim().nonEmpty(),
        children: arrayOf(Codec.lazy(() => Category)),
      },
    });

    const tree = Category.decode({
      id: " root ",
      children: [{ id: " child-1 ", children: [] }],
    });
    expect(tree).toStrictEqual({
      id: "root",
      children: [{ id: "child-1", children: [] }],
    });
    expect(Category.encode(tree)).toStrictEqual({
      id: "root",
      children: [{ id: "child-1", children: [] }],
    });
    expect(
      Category.safeDecode({
        id: "root",
        children: [{ id: " ", children: [] }],
      }),
    ).toMatchObject({
      ok: false,
      issues: [{ path: ["children", 0, "id"], code: "string.min_length" }],
    });
  });

  test("literal 支持多类型有限标量匹配并将 -0 归一为 0", () => {
    const status = literal(200, 204, 0, "pending", false, null);
    for (const item of [200, 204, 0, "pending", false, null] as const) {
      expect(status.decode(item)).toBe(item);
      expect(status.encode(item)).toBe(item);
    }
    expect(Object.is(status.decode(-0 as 0), 0)).toBe(true);
    expect(status.safeParse(500)).toMatchObject({
      ok: false,
      issues: [{ code: "literal.no_match" }],
    });
    expect(() => Reflect.apply(literal, undefined, [])).toThrow(RangeError);
    expect(() => Reflect.apply(literal, undefined, [Number.NaN])).toThrow(RangeError);
    expect(() => Reflect.apply(literal, undefined, [undefined])).toThrow(TypeError);
    expect(() => Reflect.apply(literal, undefined, [{}])).toThrow(TypeError);

    expectTypeOf<InferValue<typeof status>>().toEqualTypeOf<
      200 | 204 | 0 | "pending" | false | null
    >();
  });

  test("Codec.union 按从左到右顺序匹配分支并清理前序尝试的错误", () => {
    const timestampOrIso = Codec.union(isoDateTime(), number());

    const date = new Date("2026-01-01T00:00:00.000Z");
    expect(timestampOrIso.decode("2026-01-01T00:00:00Z")).toEqual(date);
    expect(timestampOrIso.decode(1700000000)).toBe(1700000000);

    expect(timestampOrIso.encode(date)).toBe("2026-01-01T00:00:00.000Z");
    expect(timestampOrIso.encode(1700000000)).toBe(1700000000);

    expect(timestampOrIso.safeParse(true)).toStrictEqual({
      ok: false,
      issues: [
        { path: [], code: "union.no_match", message: "Input did not match any union branch" },
      ],
    });

    const isoPreferred = Codec.union(isoDateTime(), string());
    expect(isoPreferred.decode("2026-01-01T00:00:00Z")).toBeInstanceOf(Date);
    expect(isoPreferred.decode("plain-text")).toBe("plain-text");

    expect(() => Reflect.apply(Codec.union, undefined, [string()])).toThrow(RangeError);
    expectTypeOf<InferValue<typeof timestampOrIso>>().toEqualTypeOf<Date | number>();
    expectTypeOf<InferEncoded<typeof timestampOrIso>>().toEqualTypeOf<string | number>();
  });
});
