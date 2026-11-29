import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import {
  arrayOf,
  bigint,
  Codec,
  Field,
  int,
  isoDateTime,
  Model,
  number,
  string,
  unknown,
  type InferData,
  type InferDTO,
} from "../../src/index.ts";

describe("field binding", () => {
  test("复用纯 Codec 或带别名 Field 时保留全部候选外部键名", () => {
    function product(sku: Codec<string, string> | Field<string, string, "product_code">) {
      return Model.define({ fields: { sku } });
    }

    type DTO = InferDTO<ReturnType<typeof product>>;
    expectTypeOf<DTO["sku"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<DTO["product_code"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<InferData<ReturnType<typeof product>>>().toEqualTypeOf<{ readonly sku: string }>();
    expect(product(string()).encode({ sku: "A" })).toStrictEqual({ sku: "A" });
    expect(product(string().alias("product_code")).encode({ sku: "A" })).toStrictEqual({
      product_code: "A",
    });
  });

  test("alias 覆盖生效，optional 与 required 幂等转换，Field 精确暴露对象槽位属性与派生方法", () => {
    const base = number();
    const first = base.alias("old_key").optional();
    expect(first.optional()).toBe(first);

    const rebound = first.alias("new_key").required();
    expect(rebound.required()).toBe(rebound);
    expect(rebound.source).toBe("new_key");
    expect(rebound.presence).toBe("required");
    expect(rebound.codec).toBe(base);
    expect(Object.keys(rebound).sort()).toStrictEqual([
      "codec",
      "description",
      "fallback",
      "presence",
      "source",
    ]);
    expect(rebound.codec.parse(5)).toBe(5);
    expect(rebound.codec.dump(5)).toBe(5);
    expect(rebound.codec.safeParse("bad").ok).toBe(false);
    expect(rebound.codec.safeDump("bad").ok).toBe(false);

    const CountModel = Model.define({ fields: { count: rebound } });
    expect(CountModel.decode({ new_key: 5 })).toStrictEqual({ count: 5 });
    // @ts-expect-error decode 编译期要求传入必填键 new_key
    expect(CountModel.safeDecode({}).ok).toBe(false);
    expect(CountModel.safeParse({})).toMatchObject({
      ok: false,
      issues: [{ path: ["new_key"], code: "object.missing_key" }],
    });
  });

  test("optional 在双端将缺键与值为 undefined 统一视为缺省省略，兼容表单草稿 dump 与 ES2022 标准 class 字段", () => {
    const ProfileModel = Model.define({
      fields: {
        name: string().trim().nonEmpty(),
        bio: string().trim().nonEmpty().optional(),
      },
    });

    expect(ProfileModel.decode({ name: "林舟" })).toStrictEqual({ name: "林舟" });
    expect(ProfileModel.decode({ name: "林舟", bio: undefined })).toStrictEqual({ name: "林舟" });
    expect("bio" in ProfileModel.decode({ name: "林舟", bio: undefined })).toBe(false);

    expect(ProfileModel.encode({ name: "林舟" })).toStrictEqual({ name: "林舟" });
    expect(ProfileModel.encode({ name: "林舟", bio: undefined })).toStrictEqual({ name: "林舟" });
    expect(ProfileModel.dump({ name: "林舟", bio: undefined })).toStrictEqual({ name: "林舟" });

    // ES2022 标准 class 属性声明（不加 declare）自动挂载自有 { bio: undefined }，往返安全无阻
    class ProfileEntity {
      readonly name: string;
      readonly bio?: string | undefined;
      constructor(data: InferData<typeof ProfileModel>) {
        this.name = data.name;
        this.bio = data.bio;
      }
    }
    const EntityCodec = ProfileModel.withFactory((d) => new ProfileEntity(d));
    const entity = EntityCodec.decode({ name: "  林舟  " });
    expect(Object.hasOwn(entity, "bio")).toBe(true);
    expect(entity.bio).toBeUndefined();
    expect(EntityCodec.encode(entity)).toStrictEqual({ name: "林舟" });

    // 必填字段遇到 undefined 仍严格报错
    expect(ProfileModel.safeParse({ name: undefined }).ok).toBe(false);
    expect(ProfileModel.safeParse({ name: "林舟", bio: "   " })).toMatchObject({
      ok: false,
      issues: [{ path: ["bio"], code: "string.min_length" }],
    });
  });

  test("Field.is 仅识别标准 Field 实例，拒绝展开拷贝与伪造裸对象", () => {
    const realField = string().optional().alias("external");
    const spreadCopy = { ...realField };
    const forgedTagged = {
      codec: string(),
      source: "ignored",
      presence: "optional",
      description: undefined,
      fallback: undefined,
      [Symbol.toStringTag]: "modvia.Field",
    } as const;

    expect(Field.is(realField)).toBe(true);
    expect(Field.is(spreadCopy)).toBe(false);
    expect(Field.is(forgedTagged)).toBe(false);
    expect(Field.is(string())).toBe(false);

    expect(() => Model.define({ fields: { code: spreadCopy as never } })).toThrow(TypeError);
  });

  test("Field 槽位级元数据（alias / optional / describe / or）在同一等级内顺序无关，且不克隆底层 codec", () => {
    const list = arrayOf(isoDateTime().nullable());
    const required = Model.define({ fields: { dates: list } });
    const firstOrder = Model.define({
      fields: {
        dates: list.or(false).alias("event_dates").optional().describe("Event schedule"),
      },
    });
    const reordered = Model.define({
      fields: {
        dates: list.optional().describe("Event schedule").or(false).alias("event_dates"),
      },
    });
    expect(firstOrder.fields.dates.description).toBe("Event schedule");
    expect(reordered.fields.dates.description).toBe("Event schedule");
    expect(Codec.inspect(firstOrder.fields.dates).description).toBe("Event schedule");
    expect(Codec.inspect(reordered.fields.dates).description).toBe("Event schedule");

    const baseStr = string();
    const describedSlot = baseStr.alias("item_code").describe("Code").optional();
    expect(describedSlot.codec).toBe(baseStr);
    expect(describedSlot.description).toBe("Code");
    expect(Codec.inspect(describedSlot).description).toBe("Code");
    expect(Codec.inspect(baseStr.describe("Code").alias("item_code").optional()).description).toBe(
      "Code",
    );

    const stamp = "2026-01-01T00:00:00.000Z";
    expect(required.decode({ dates: [null, stamp] })).toStrictEqual({
      dates: [null, new Date(stamp)],
    });
    expect(required.safeParse({}).ok).toBe(false);
    expect(list.safeParse([undefined]).ok).toBe(false);

    for (const model of [firstOrder, reordered]) {
      expect(model.decode({})).toStrictEqual({});
      expect(model.encode({})).toStrictEqual({});
      expect(model.decode({ event_dates: false })).toStrictEqual({ dates: false });
      expect(model.encode({ dates: [new Date(stamp), null] })).toStrictEqual({
        event_dates: [stamp, null],
      });
      expect(model.safeParse({ event_dates: [null, false] })).toMatchObject({
        ok: false,
        issues: [{ path: ["event_dates", 1], code: "type.string" }],
      });
      expect(model.safeEncode({ dates: [new Date(Number.NaN)] })).toMatchObject({
        ok: false,
        issues: [{ path: ["dates", 0], code: "type.date" }],
      });
    }

    expectTypeOf<InferData<typeof required>>().toEqualTypeOf<{ readonly dates: (Date | null)[] }>();
    expectTypeOf<InferData<typeof firstOrder>>().toEqualTypeOf<{
      readonly dates?: (Date | null)[] | false | undefined;
    }>();
    expectTypeOf<InferDTO<typeof firstOrder>>().toEqualTypeOf<{
      event_dates?: (string | null)[] | false | undefined;
    }>();
    expectTypeOf<InferDTO<typeof reordered>>().toEqualTypeOf<InferDTO<typeof firstOrder>>();
  });

  test("default 在缺键或值为 undefined 时填入默认值并经底层 Codec 规范化与守卫校验，原生支持 bigint 与 unknown", () => {
    const Pagination = Model.define({
      fields: {
        page: int().positive().default(1).alias("page_no"),
        handle: string().trim().nonEmpty().default("  guest  "),
        quota: bigint().nonNegative().default(0n),
        meta: unknown().default(null),
        tags: arrayOf(string()).default(() => []),
      },
    });

    const first = Pagination.decode({});
    const second = Pagination.decode({ page_no: undefined, handle: undefined });
    expect(first).toStrictEqual({ page: 1, handle: "guest", quota: 0n, meta: null, tags: [] });
    expect(second).toStrictEqual({ page: 1, handle: "guest", quota: 0n, meta: null, tags: [] });
    expect(first.tags).not.toBe(second.tags);
    expect(Pagination.encode(first)).toStrictEqual({
      page_no: 1,
      handle: "guest",
      quota: 0n,
      meta: null,
      tags: [],
    });

    // 非 undefined 的非法显式值（如 null）照常报错
    expect(Pagination.safeParse({ page_no: null }).ok).toBe(false);

    // 违反底层 Codec 约束的坏默认值在解码缺省注入时被严格拦截，绝不流入领域层
    const BrokenDefault = Model.define({
      fields: {
        age: int().positive().default(-5).alias("user_age"),
        blank: string().trim().nonEmpty().default("   "),
      },
    });
    expect(BrokenDefault.safeDecode({})).toMatchObject({
      ok: false,
      issues: [
        { path: ["user_age"], code: "integer.gt" },
        { path: ["blank"], code: "string.min_length" },
      ],
    });

    expectTypeOf<InferData<typeof Pagination>>().toEqualTypeOf<{
      readonly page: number;
      readonly handle: string;
      readonly quota: bigint;
      readonly meta: unknown;
      readonly tags: string[];
    }>();

    // @ts-expect-error 非原始可变值必须通过工厂函数提供默认值，防止实例间共享同一引用
    expect(() => arrayOf(string()).default([])).toThrow(TypeError);
  });
});
