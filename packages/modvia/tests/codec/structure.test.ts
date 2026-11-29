import { describe, expect, test } from "vite-plus/test";
import { jsonOf } from "../../src/formats.ts";
import {
  Alias,
  arrayOf,
  bigint,
  boolean,
  Codec,
  int,
  literal,
  Model,
  number,
  recordOf,
  string,
  tupleOf,
  unknown,
  type CodecContext,
} from "../../src/index.ts";

const Stamped = Model.define({ fields: { createdAt: string().alias("created_at") } });

function flagCreatedAt(value: { readonly createdAt: string } | null, ctx: CodecContext): void {
  if (value?.createdAt === "x") {
    ctx.issue({ code: "stamp.flagged", message: "flagged", path: ["createdAt"] });
  }
}

describe("跨层组合的结构契约", () => {
  test("Model.check 沿嵌套模型、数组、元组、字典与多态联合递归翻译完整外部路径，且不跨非模型 pipe 泄漏", () => {
    expect(Stamped.check(flagCreatedAt).safeParse({ created_at: "x" })).toMatchObject({
      ok: false,
      issues: [{ path: ["created_at"], code: "stamp.flagged" }],
    });
    expect(Stamped.nullable().check(flagCreatedAt).safeParse({ created_at: "x" })).toMatchObject({
      ok: false,
      issues: [{ path: ["created_at"], code: "stamp.flagged" }],
    });
    expect(
      Codec.lazy(() => Stamped)
        .check(flagCreatedAt)
        .safeParse({ created_at: "x" }),
    ).toMatchObject({
      ok: false,
      issues: [{ path: ["created_at"], code: "stamp.flagged" }],
    });

    // 多层嵌套：Model -> arrayOf -> Model.union（分支同名字段映射到不同外部别名）
    const CardPay = Model.define({
      fields: {
        method: literal("card").alias("pay_method"),
        accountNo: string().alias("card_number"),
      },
    });
    const BankPay = Model.define({
      fields: {
        method: literal("bank").alias("pay_method"),
        accountNo: string().alias("bank_iban"),
      },
    });
    const Payment = Model.union("method", [CardPay, BankPay]);

    const Order = Model.define({
      alias: Alias.snakeCase,
      fields: {
        linePayments: arrayOf(Payment),
        pair: tupleOf(Stamped, int()),
        byRegion: recordOf(Stamped),
      },
    }).check((order, ctx) => {
      if (order.linePayments[0]?.accountNo === "bad") {
        ctx.issue({
          code: "order.bad_payment",
          message: "Bad payment account",
          path: ["linePayments", 0, "accountNo"],
        });
      }
      if (order.pair[0].createdAt === "bad") {
        ctx.issue({
          code: "order.bad_pair",
          message: "Bad pair timestamp",
          path: ["pair", 0, "createdAt"],
        });
      }
      if (order.byRegion.cn?.createdAt === "bad") {
        ctx.issue({
          code: "order.bad_region",
          message: "Bad region timestamp",
          path: ["byRegion", "cn", "createdAt"],
        });
      }
    });

    const decodeFailure = Order.safeDecode({
      line_payments: [{ pay_method: "bank", bank_iban: "bad" }],
      pair: [{ created_at: "bad" }, 1],
      by_region: { cn: { created_at: "bad" } },
    });
    expect(decodeFailure).toMatchObject({
      ok: false,
      issues: [
        { path: ["line_payments", 0, "bank_iban"], code: "order.bad_payment" },
        { path: ["pair", 0, "created_at"], code: "order.bad_pair" },
        { path: ["by_region", "cn", "created_at"], code: "order.bad_region" },
      ],
    });

    // 自定义跨形态转换器置于 Model 下游时，不再把上游 DTO 别名错误泄漏到下游业务输出
    const Envelope = Model.define({
      fields: { payload: string().alias("raw_payload") },
    });
    const Unwrap = Codec.define<{ readonly payload: string }, { readonly payload: string }>({
      decode: (env) => ({ payload: (env as { readonly payload: string }).payload }),
      encode: (dict) => ({ payload: (dict as { readonly payload: string }).payload }),
    });
    const CheckedUnwrap = Envelope.pipe(Unwrap).check((dict, ctx) => {
      if (dict.payload === "flag") {
        ctx.issue({ code: "dict.flagged", message: "flagged", path: ["payload"] });
      }
    });
    expect(CheckedUnwrap.safeDecode({ raw_payload: "flag" })).toMatchObject({
      ok: false,
      issues: [{ path: ["payload"], code: "dict.flagged" }],
    });

    // 容器包裹的跨形态不透明转换同样隔离上游 DTO 别名，而模型联合经透明 pipe 下游仍精确翻译分支别名
    const ArrayWrappedUnwrap = arrayOf(Envelope)
      .pipe(arrayOf(Unwrap))
      .check((items, ctx) => {
        if (items[0]?.payload === "flag") {
          ctx.issue({ code: "dict.flagged", message: "flagged", path: [0, "payload"] });
        }
      });
    expect(ArrayWrappedUnwrap.safeDecode([{ raw_payload: "flag" }])).toMatchObject({
      ok: false,
      issues: [{ path: [0, "payload"], code: "dict.flagged" }],
    });

    const DownstreamPayment = Model.union("method", [
      Model.define({ fields: { method: literal("card"), accountNo: string() } }),
      Model.define({ fields: { method: literal("bank"), accountNo: string() } }),
    ]);
    const PipedPayment = Payment.pipe(DownstreamPayment).check((pay, ctx) => {
      if (pay.accountNo === "bad") {
        ctx.issue({ code: "pay.bad", message: "bad", path: ["accountNo"] });
      }
    });
    expect(PipedPayment.safeDecode({ pay_method: "card", card_number: "bad" })).toMatchObject({
      ok: false,
      issues: [{ path: ["card_number"], code: "pay.bad" }],
    });

    // 约束基类追加改变值域的 normalize 时双端复验基类，pipe 串联同类型规范化与下游约束守住闭合律
    const TrimmedMin3 = string()
      .minLength(3)
      .normalize((s) => s.trim());
    expect(TrimmedMin3.safeDecode("   ")).toMatchObject({
      ok: false,
      issues: [{ code: "string.min_length" }],
    });
    expect(
      Model.define({ fields: { code: TrimmedMin3.default("   ") } }).safeDecode({}),
    ).toMatchObject({
      ok: false,
      issues: [{ path: ["code"], code: "string.min_length" }],
    });

    const PipedTrimMin5 = string().trim().pipe(string().minLength(5));
    expect(PipedTrimMin5.safeEncode("  hi  ")).toMatchObject({
      ok: false,
      issues: [{ code: "string.min_length" }],
    });

    const BoundedPipe = int().min(10).pipe(int().max(20));
    expect(Model.define({ fields: { n: BoundedPipe.default(5) } }).safeDecode({})).toMatchObject({
      ok: false,
      issues: [{ path: ["n"], code: "integer.min" }],
    });

    // unknown().default(...) 在编码 { meta: undefined } 时一步收敛至默认值，满足一步编码规范化律
    const UnknownDefaultModel = Model.define({
      fields: { meta: unknown().default("auto") },
    });
    expect(UnknownDefaultModel.decode({})).toStrictEqual({ meta: "auto" });
    expect(UnknownDefaultModel.encode({ meta: undefined })).toStrictEqual({ meta: "auto" });

    // IssueParams 拒绝循环引用与可变内建对象，Codec.extendStandard 叠加合并多份扩展
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(() => string().refine(() => false, "custom.err", "err", cyc)).toThrow(TypeError);
    expect(() => string().refine(() => false, "custom.err", "err", { at: new Date() })).toThrow(
      TypeError,
    );

    const extTwice = Codec.extendStandard(Codec.extendStandard(string(), { a: 1 }), { b: 2 });
    expect(extTwice["~standard"].a).toBe(1);
    expect(extTwice["~standard"].b).toBe(2);
  });

  test("describe 在全部带自有方法的 Codec 族上保留方法集合，且接入上游 pipe 时不篡改外层说明", () => {
    expect(string().describe("d").trim().decode(" a ")).toBe("a");
    expect(arrayOf(int()).describe("d").nonEmpty().safeDecode([]).ok).toBe(false);
    expect(int().describe("d").positive().fromString().decode("3")).toBe(3);
    expect(int().fromString().describe("d").positive().safeDecode("0").ok).toBe(false);
    expect(boolean().describe("d").fromString().caseSensitive().safeDecode("TRUE").ok).toBe(false);
    expect(string().trim().pipe(int().fromString()).describe("d").max(5).safeDecode("9").ok).toBe(
      false,
    );
    expect(jsonOf(arrayOf(string())).describe("d").maxLength(1).safeDecode('["a","b"]').ok).toBe(
      false,
    );
    const Defined = Codec.define({
      state: { suffix: "" },
      decode: (input, ctx) => `${String(input)}${ctx.state.suffix}`,
      encode: (input) => String(input),
      methods: { suffix: (suffix: string) => ({ suffix }) },
    });
    expect(Defined.describe("d").suffix("!").decode("a")).toBe("a!");
    const Described = Stamped.describe("d");
    expect(Described.strict().safeParse({ created_at: "a", extra: 1 }).ok).toBe(false);
    expect(Described.pick("createdAt").decode({ created_at: "a" })).toStrictEqual({
      createdAt: "a",
    });

    // TraitCodec 接入上游 pipe 时：自身 description 保留在 second 节点，不覆盖外层或 first 节点
    const PipedInt = int()
      .fromString()
      .describe("Wire int text")
      .pipe(int().min(1).describe("Positive integer"));
    const pipedDesc = Codec.inspect(PipedInt);
    if (pipedDesc.kind !== "pipe") throw new Error("Expected pipe");
    expect(pipedDesc.description).toBeUndefined();
    expect(Codec.inspect(pipedDesc.first).description).toBe("Wire int text");
    expect(Codec.inspect(pipedDesc.second).description).toBe("Positive integer");

    // 多层串联的 TraitCodec 完整保留中间 pipe 与最内层节点的各自 description
    const MidPipe = int()
      .fromString()
      .pipe(int().min(1).describe("Inner int"))
      .describe("Middle pipe");
    const OuterPipe = string().trim().pipe(MidPipe).max(100);
    const outerDesc = Codec.inspect(OuterPipe);
    if (outerDesc.kind !== "pipe") throw new Error("Expected outer pipe");
    const midDesc = Codec.inspect(outerDesc.second);
    if (midDesc.kind !== "pipe") throw new Error("Expected middle pipe");
    expect(midDesc.description).toBe("Middle pipe");
    expect(Codec.inspect(midDesc.second).description).toBe("Inner int");
  });

  test("describe 与 fromString 换序等价，外层说明完整保留", () => {
    for (const family of [int(), number(), bigint()] as const) {
      expect(Codec.inspect(family.describe("wire").fromString())).toStrictEqual(
        Codec.inspect(family.fromString().describe("wire")),
      );
      expect(Codec.inspect(family.describe("wire").fromString()).description).toBe("wire");
    }
    expect(Codec.inspect(boolean().describe("wire").fromString())).toStrictEqual(
      Codec.inspect(boolean().fromString().describe("wire")),
    );
    expect(Codec.inspect(boolean().describe("wire").fromString()).description).toBe("wire");
  });

  test("Codec.extendStandard 挂载扩展后，任何后续派生（含幂等 strict 与 brand）均统一剥离扩展", () => {
    const converter = Object.freeze({ input: () => ({}), output: () => ({}) });
    const Base = Stamped.strict();
    const Extended = Codec.extendStandard(Base, { jsonSchema: converter });

    expect(Extended["~standard"].jsonSchema).toBe(converter);
    expect(Extended["~standard"].vendor).toBe("modvia");
    expect(Codec.inspect(Extended)).toStrictEqual(Codec.inspect(Base));
    expect(Extended.safeParse({ created_at: "a", extra: 1 }).ok).toBe(false);
    expect(arrayOf(Extended).decode([{ created_at: "a" }])).toStrictEqual([{ createdAt: "a" }]);
    expect(Extended.pick("createdAt").decode({ created_at: "b" })).toStrictEqual({
      createdAt: "b",
    });

    // 任何派生操作均剥离实例专属的 ~standard 扩展
    expect("jsonSchema" in Extended.describe("next")["~standard"]).toBe(false);
    expect("jsonSchema" in Extended.strict()["~standard"]).toBe(false);
    expect("jsonSchema" in Extended.brand<"StampedId">()["~standard"]).toBe(false);
    const ExtendedInt = Codec.extendStandard(int(), { jsonSchema: converter });
    expect("jsonSchema" in ExtendedInt.min(1)["~standard"]).toBe(false);
    expect("jsonSchema" in ExtendedInt.brand<"Count">()["~standard"]).toBe(false);
    expect(ExtendedInt.fromString().decode("3")).toBe(3);

    expect(() => Codec.extendStandard(Base, { validate: () => ({}) })).toThrow(RangeError);
    expect(() => Codec.extendStandard(Base, new Date() as never)).toThrow(TypeError);
    expect(() =>
      Codec.extendStandard({ decode: String, encode: String } as never, { jsonSchema: converter }),
    ).toThrow(TypeError);
  });

  test("Codec.define 的 ctx.run 按方向分型、支持多错收集并严格守卫 Failed 契约", () => {
    const PortText = int().min(1).max(65535).fromString();
    const HostPort = Codec.define({
      decode(input, ctx) {
        if (typeof input !== "string") {
          return ctx.fail("type.string", "Expected host:port string");
        }
        const [rawHost, rawPort, ...extra] = input.split(":");
        if (extra.length > 0 || rawPort === undefined) {
          return ctx.fail("endpoint.syntax", "Expected host:port");
        }
        const host = ctx.run(string().trim().nonEmpty(), rawHost, "host");
        const port = ctx.run(PortText, rawPort, "port");
        if (ctx.failed(host)) return host;
        if (ctx.failed(port)) return port;
        return { host, port };
      },
      encode(input, ctx) {
        if (typeof input !== "object" || input === null) {
          return ctx.fail("type.object", "Expected endpoint object");
        }
        const candidate = input as Record<string, unknown>;
        const host = ctx.run(string().trim().nonEmpty(), candidate.host, "host");
        const port = ctx.run(PortText, candidate.port, "port");
        if (ctx.failed(host)) return host;
        if (ctx.failed(port)) return port;
        const portText: string = port;
        return `${host}:${portText}`;
      },
    });

    const endpoint = HostPort.decode(" api.modvia.dev :443");
    expect(endpoint).toStrictEqual({ host: "api.modvia.dev", port: 443 });
    expect(HostPort.encode(endpoint)).toBe("api.modvia.dev:443");

    expect(HostPort.safeDecode(" :0")).toMatchObject({
      ok: false,
      issues: [
        { path: ["host"], code: "string.min_length" },
        { path: ["port"], code: "integer.min" },
      ],
    });
    expect(HostPort.safeDump({ host: "", port: 70000 })).toMatchObject({
      ok: false,
      issues: [
        { path: ["host"], code: "string.min_length" },
        { path: ["port"], code: "integer.max" },
      ],
    });

    // 传入 Field 或裸对象给 ctx.run 立即抛 TypeError
    const BadChild = Codec.define({
      decode(input, ctx) {
        return ctx.run(string().optional() as never, input);
      },
      encode: (input) => input,
    });
    expect(() => BadChild.safeParse("x")).toThrow(TypeError);

    const FakeChild = Codec.define({
      decode(input, ctx) {
        return ctx.run({ decode: String, encode: String } as never, input);
      },
      encode: (input) => input,
    });
    expect(() => FakeChild.safeParse("x")).toThrow(TypeError);

    // 缓存历史 Failed 并在无问题的运行中伪造返回会触发 TypeError，守住「失败 ⇒ 至少一条问题」
    let cachedFailed: unknown;
    const ForgedReturn = Codec.define({
      decode(input, ctx) {
        if (input === "capture") {
          cachedFailed = ctx.run(int(), "not-int");
          return 0;
        }
        return cachedFailed as never;
      },
      encode: (input) => input,
    });
    expect(ForgedReturn.safeParse("capture").ok).toBe(false);
    expect(() => ForgedReturn.safeParse("forge")).toThrow(TypeError);

    let leakedCtx: { run(child: typeof PortText, input: unknown): unknown } | undefined;
    const CaptureRun = Codec.define({
      decode(input, ctx) {
        leakedCtx = ctx;
        expect(Object.isFrozen(Object.getPrototypeOf(ctx))).toBe(true);
        expect(() => {
          (ctx as unknown as { state: unknown }).state = { hacked: true };
        }).toThrow(TypeError);
        expect(() => {
          (ctx as unknown as { issue: unknown }).issue = () => {};
        }).toThrow(TypeError);
        return String(input);
      },
      encode: (input) => String(input),
    });
    expect(CaptureRun.parse("ok")).toBe("ok");
    expect(() => leakedCtx?.run(PortText, "80")).toThrow(Error);
  });

  test("执行方法可解构独立调用，构建方法基于原型并严格要求有效接收者 this", () => {
    const Port = int().fromString();
    const { parse, safeParse, encode, dump } = Port;
    expect(["80", "443"].map(parse)).toStrictEqual([80, 443]);
    expect(safeParse("80")).toStrictEqual({ ok: true, value: 80 });
    expect([80, 443].map(encode)).toStrictEqual(["80", "443"]);
    expect(dump(80)).toBe("80");

    const baseInt = int();
    expect(Object.hasOwn(baseInt, "min")).toBe(false);
    expect(Object.hasOwn(baseInt, "fromString")).toBe(false);
    const detachedMin = baseInt.min;
    // @ts-expect-error 构建方法要求以标准 Codec 作为 this，不可脱绑直接调用
    expect(() => detachedMin(1)).toThrow(TypeError);
    // oxlint-disable-next-line typescript/unbound-method -- 验证脱绑调用被编译期与运行期同时拦截
    const detachedOptional = baseInt.optional;
    // @ts-expect-error Codec.optional 同样要求有效 this
    expect(() => detachedOptional()).toThrow(TypeError);

    const pipedInt = string().trim().pipe(int().fromString());
    const rootFromString = Reflect.get(baseInt, "fromString") as () => unknown;
    expect(() => Reflect.apply(rootFromString, pipedInt, [])).toThrow(TypeError);

    const RefinedBranch = Model.define({
      fields: {
        kind: string()
          .or("a")
          .refine((v) => v === "a", "only.a", "only a"),
      },
    });
    const PlainBranch = Model.define({ fields: { kind: string().or("b") } });
    expect(() => Model.union("kind", [RefinedBranch, PlainBranch])).toThrow(TypeError);
  });
});
