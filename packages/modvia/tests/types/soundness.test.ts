import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import { jsonOf, jsonString, type JsonValue } from "../../src/formats.ts";
import {
  bigint,
  Codec,
  Field,
  int,
  isoDateTime,
  literal,
  Model,
  number,
  recordOf,
  string,
  tupleOf,
  unknown,
  type Branded,
  type InferData,
  type NumberCodec,
  type StandardCodec,
  type StandardField,
} from "../../src/index.ts";

describe("静态类型健全性、型变契约与边界反例守卫", () => {
  test("Codec<T, Encoded> 对 T 与 Encoded 双端严格不变，而 StandardCodec<out T, out Encoded> 严格协变", () => {
    const literalA = literal("a");
    const plainString = string();

    // StandardCodec 协变：窄类型 Codec 可安全传入宽类型容器/组合子参数槽
    const widenedStandard: StandardCodec<string, string> = literalA;
    expect(widenedStandard.parse("a")).toBe("a");

    // @ts-expect-error Codec 在 T 与 Encoded 上严格不变：禁止将 Codec<"a", "a"> 拓宽为 Codec<string, string>（否则 encode("b") 将逃逸类型检查）
    const _illegalWiden: Codec<string, string> = literalA;
    void _illegalWiden;

    // @ts-expect-error Codec 在 T 与 Encoded 上严格不变：禁止将 Codec<string, string> 收窄为 Codec<"a", "a">
    const _illegalNarrow: Codec<"a", "a"> = plainString;
    void _illegalNarrow;

    // Field 方法返回严格不变的 Codec，而 StandardField 对外保持协变只读协议
    const fieldA = literalA.optional();
    const widenedField: StandardField<string, string, undefined, "optional"> = fieldA;
    expect(Field.is(widenedField)).toBe(true);
  });

  test(".brand<Name>() 强制显式非空字面量品牌名，保留 null/undefined 分支且对 unknown 不坍缩为 never", () => {
    const invokeMissing = () => {
      // @ts-expect-error 缺少类型参数 Name 时要求不可满足参数，拒绝静默品牌污染
      return string().brand();
    };
    void invokeMissing;

    const invokeWide = () => {
      // @ts-expect-error 禁止宽泛 string 作为品牌名
      return string().brand<string>();
    };
    void invokeWide;

    const invokeEmpty = () => {
      // @ts-expect-error 禁止空字符串作为品牌名
      return string().brand<"">();
    };
    void invokeEmpty;

    // nullable + brand：null 分支保持原样不被吞没，未收窄前禁止当作 string 调用
    const NullableId = string().nullable().brand<"UserId">();
    const idOrNull = NullableId.decode(null);
    expect(idOrNull).toBeNull();
    expectTypeOf(idOrNull).toEqualTypeOf<Branded<string, "UserId"> | null>();
    if (Math.random() < 0) {
      // @ts-expect-error 未排除 null 前禁止访问 string 方法
      idOrNull.toUpperCase();
    }

    // unknown + brand：判空与 typeof 收窄时分支保持精确类型，不坍缩为 never
    const RawToken = unknown().brand<"RawToken">();
    const raw = RawToken.decode(null);
    if (raw === null) {
      expectTypeOf(raw).toEqualTypeOf<null>();
    } else if (typeof raw === "string") {
      expect(raw.length).toBeGreaterThanOrEqual(0);
    }
  });

  test(".pipe() 与 Codec.pipe() 严格锁死中间桥接类型双端相等（拦截单向协变拓宽）", () => {
    const checkIllegalPipes = () => {
      // @ts-expect-error 上游输出 string | null 不能接入仅接受 string 的下游
      string().nullable().pipe(isoDateTime());
      // @ts-expect-error 上游输出 string | 0 不能接入仅接受 string 的下游
      string().or(0).pipe(string().trim());
      // @ts-expect-error 上游输出字面量 "a" 与下游期望完整 string 不满足双端等价（下游 encode 可能产出任意 string 击穿上游）
      literal("a").pipe(string().trim());
      // @ts-expect-error unknown 不能未经收窄接入 string 下游
      unknown().pipe(isoDateTime());

      // @ts-expect-error Codec.pipe 同样严格锁死中间类型双端相等
      Codec.pipe(literal("a"), string().trim());
      // @ts-expect-error Codec.pipe 拦截可空上游接入非空下游
      Codec.pipe(string().nullable(), isoDateTime());
    };
    void checkIllegalPipes;

    // 合法同类型双向管道可顺畅编译与执行
    const CleanIso = string().trim().pipe(isoDateTime());
    expect(CleanIso.decode(" 2026-11-09T00:00:00.000Z ").toISOString()).toBe(
      "2026-11-09T00:00:00.000Z",
    );
  });

  test("构建方法在编译期与运行期同时拒绝脱绑 this 调用，NumberCodec<Encoded> 忠实保留自定义 Encoded", () => {
    const s = string();
    const f = s.optional();
    const m = Model.define({ fields: { id: s } });

    const detachedTrim = s.trim;
    // @ts-expect-error Trait 方法要求以 StandardCodec 作为接收者
    expect(() => detachedTrim()).toThrow(TypeError);

    // oxlint-disable-next-line typescript/unbound-method -- 验证 Field 方法脱绑调用在编译期与运行期均被拦截
    const detachedDescribeField = f.describe;
    // @ts-expect-error Field 方法要求以 StandardField 作为接收者
    expect(() => detachedDescribeField("doc")).toThrow(TypeError);

    // oxlint-disable-next-line typescript/unbound-method -- 验证 Model 方法脱绑调用在编译期与运行期均被拦截
    const detachedStrict = m.strict;
    // @ts-expect-error Model 方法要求以 Model 作为接收者
    expect(() => detachedStrict()).toThrow(TypeError);
    const checkWrongModelReceiver = () => {
      // @ts-expect-error Model 专属方法禁止通过 .call 绑定到普通标量 Codec
      m.strict.call(s);
    };
    void checkWrongModelReceiver;

    // NumberCodec<0 | 1> 忠实保留自定义 Encoded 且不暴露仅限根实例的 .fromString()
    type BinaryNumberCodec = NumberCodec<0 | 1>;
    expectTypeOf<BinaryNumberCodec["encode"]>().toEqualTypeOf<
      (this: void, value: number) => 0 | 1
    >();
    expectTypeOf<
      "fromString" extends keyof BinaryNumberCodec ? true : false
    >().toEqualTypeOf<false>();
    expectTypeOf<
      "fromString" extends keyof ReturnType<typeof number> ? true : false
    >().toEqualTypeOf<true>();
  });

  test("Model.withFactory 拒绝函数与数组实体，jsonOf 拒绝非 JSON 外部表示，exactOptionalPropertyTypes 诚实表达 undefined", () => {
    const Base = Model.define({
      fields: {
        id: string(),
        note: string().optional(),
      },
    });

    // exactOptionalPropertyTypes 开启下，InferData 允许显式携带 { note: undefined }
    const dataWithUndefined: InferData<typeof Base> = { id: "u-1", note: undefined };
    expect(Base.encode(dataWithUndefined)).toStrictEqual({ id: "u-1" });

    const checkIllegalFactoryAndJson = () => {
      // @ts-expect-error withFactory 禁止返回函数（非可按名读取属性的模型实例）
      Base.withFactory(() => () => {});
      // @ts-expect-error withFactory 禁止返回数组
      Base.withFactory(() => ["u-1"]);

      // @ts-expect-error jsonOf 禁止包装外部编码类型为 bigint 的 Codec
      jsonOf(bigint());
      // @ts-expect-error jsonOf 禁止包装含 bigint DTO 字段的 Model
      jsonOf(Model.define({ fields: { amount: bigint() } }));
      // @ts-expect-error jsonOf 禁止包装外部编码类型为 unknown 的 Codec
      jsonOf(unknown());
      // @ts-expect-error jsonOf 禁止包装含 unknown DTO 字段的 Model
      jsonOf(Model.define({ fields: { raw: unknown() } }));
      // @ts-expect-error jsonOf 禁止包装外部编码类型为 Date 的自定义 Codec
      jsonOf(Codec.define<Date, Date>({ decode: (d) => d as Date, encode: (d) => d as Date }));
      const RequiredUndefCodec = Codec.define<{ a: string | undefined }, { a: string | undefined }>(
        {
          decode: (v) => v as { a: string | undefined },
          encode: (v) => v as { a: string | undefined },
        },
      );
      // @ts-expect-error jsonOf 禁止包装必填字段外部类型为 string | undefined 的自定义 Codec
      jsonOf(RequiredUndefCodec);

      const DefaultedDiscBranch = Model.define({ fields: { kind: literal("a").default("a") } });
      const ValidDiscBranch = Model.define({ fields: { kind: literal("b") } });
      // @ts-expect-error Model.union 编译期拦截带 .default() 的非必填判别字段分支
      Model.union("kind", [DefaultedDiscBranch, ValidDiscBranch]);
    };
    void checkIllegalFactoryAndJson;

    // 合法 JSON 结构（无索引签名 interface + 可选属性、元组、JsonValue、字典、空模型、品牌标量）均可顺畅传入 jsonOf
    interface PlainDto {
      id: string;
      note?: string | undefined;
    }
    const InterfaceCodec = Codec.define<PlainDto, PlainDto>({
      decode: (v) => v as PlainDto,
      encode: (v) => v as PlainDto,
    });
    const JsonValuePassthrough = Codec.define<JsonValue, JsonValue>({
      decode: (v) => v as JsonValue,
      encode: (v) => v as JsonValue,
    });
    expect(jsonOf(InterfaceCodec).decode('{"id":"1"}')).toStrictEqual({ id: "1" });
    expect(jsonOf(tupleOf(string(), int())).decode('["a",1]')).toStrictEqual(["a", 1]);
    expect(jsonOf(JsonValuePassthrough).decode('{"x":[1,true]}')).toStrictEqual({ x: [1, true] });
    expect(jsonOf(recordOf(JsonValuePassthrough)).decode('{"k":null}')).toStrictEqual({ k: null });
    expect(jsonOf(Model.define({ fields: {} })).decode("{}")).toStrictEqual({});
    expect(jsonOf(string().brand<"Id">()).decode('"u-1"')).toBe("u-1");
    expect(jsonOf(jsonString()).decode('"{\\"k\\":1}"')).toStrictEqual({ k: 1 });

    // unknown().default(...) 在编码 { raw: undefined } 时一步归一为默认值
    const WithUnknownDefault = Model.define({ fields: { raw: unknown().default("fallback") } });
    expect(WithUnknownDefault.encode({ raw: undefined })).toStrictEqual({ raw: "fallback" });

    expect(() => Base.withFactory((() => () => {}) as never).parse({ id: "u-1" })).toThrow(
      TypeError,
    );
  });
});
