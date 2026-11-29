import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import {
  Alias,
  arrayOf,
  Codec,
  int,
  isoDateTime,
  literal,
  Model,
  number,
  string,
  type InferData,
  type InferDTO,
  type InferEncoded,
  type InferModel,
  type InferValue,
} from "../../src/index.ts";

const BaseUser = Model.define({
  fields: {
    id: string(),
    name: string().trim().nonEmpty(),
    role: literal("admin", "member"),
    createdAt: isoDateTime().alias("created_at"),
    bio: string().optional(),
  },
});

class UserAccount {
  readonly #id: string;
  declare readonly name: string;
  declare readonly role: "admin" | "member";
  declare readonly createdAt: Date;
  declare readonly bio?: string | undefined;

  constructor({ id, ...rest }: InferData<typeof BaseUser>) {
    this.#id = id;
    Object.assign(this, rest);
  }

  get id(): string {
    return this.#id;
  }
}

const UserAccountModel = BaseUser.withFactory((data) => new UserAccount(data));

describe("model introspection & derivation", () => {
  test("公开冻结的 fields 描述符表且不泄漏符号属性", () => {
    expect(Object.isFrozen(BaseUser.fields)).toBe(true);
    expect(Object.keys(BaseUser.fields)).toEqual(["id", "name", "role", "createdAt", "bio"]);
    expect(BaseUser.fields.createdAt.source).toBe("created_at");
    expect(UserAccountModel.fields).toBe(BaseUser.fields);
  });

  test("pick 与 omit 保留字段别名与可选性，并将工厂模型重置回纯数据输出", () => {
    const Summary = UserAccountModel.pick("id", "createdAt", "bio");
    const CreatePayload = BaseUser.omit("id", "createdAt");

    const stamp = "2026-11-09T00:00:00.000Z";
    const summary = Summary.decode({ id: "u-1", created_at: stamp });
    expect(summary).not.toBeInstanceOf(UserAccount);
    expect(summary).toStrictEqual({ id: "u-1", createdAt: new Date(stamp) });
    expect(Summary.encode(summary)).toStrictEqual({ id: "u-1", created_at: stamp });

    const createData = CreatePayload.decode({ name: "  林舟  ", role: "admin" });
    expect(createData).toStrictEqual({ name: "林舟", role: "admin" });
    expect(CreatePayload.encode(createData)).toStrictEqual({ name: "林舟", role: "admin" });

    expectTypeOf<InferModel<typeof Summary>>().toEqualTypeOf<{
      readonly id: string;
      readonly createdAt: Date;
      readonly bio?: string | undefined;
    }>();
    expectTypeOf<InferData<typeof CreatePayload>>().toEqualTypeOf<{
      readonly name: string;
      readonly role: "admin" | "member";
      readonly bio?: string | undefined;
    }>();

    // @ts-expect-error 不存在的字段名在编译期与定义期均被拒绝
    expect(() => BaseUser.pick("unknown")).toThrow(RangeError);
    // @ts-expect-error 不存在的字段名在编译期与定义期均被拒绝
    expect(() => BaseUser.omit("unknown")).toThrow(RangeError);
  });

  test("extend 支持自动继承父模型级 alias 策略、数字/字符串同名键安全覆写，并在定义期拦截外部别名冲突", () => {
    const SnakeAccount = Model.define({
      alias: Alias.snakeCase,
      fields: {
        userId: string(),
      },
    }).strict();

    // extend 自动将父模型 Alias.snakeCase 应用于未显式声明 .alias() 的新增/覆写字段，同时保留显式 .alias() 优先级
    const ExtendedSnake = SnakeAccount.extend({
      userId: int(),
      roleName: string(),
      customCode: string().alias("CUSTOM_CODE"),
    });
    expect(
      ExtendedSnake.decode({ user_id: 7, role_name: "owner", CUSTOM_CODE: "C-1" }),
    ).toStrictEqual({
      userId: 7,
      roleName: "owner",
      customCode: "C-1",
    });
    expect(ExtendedSnake.encode({ userId: 7, roleName: "owner", customCode: "C-1" })).toStrictEqual(
      {
        user_id: 7,
        role_name: "owner",
        CUSTOM_CODE: "C-1",
      },
    );
    expect(
      ExtendedSnake.safeParse({ user_id: 7, role_name: "owner", CUSTOM_CODE: "C-1", extra: 1 }).ok,
    ).toBe(false);

    // 数字键与同名字符串键互覆写不坍缩为 never
    const NumBase = Model.define({ fields: { 1: int() } });
    const NumOverridden = NumBase.extend({ "1": string() });
    expectTypeOf<InferData<typeof NumOverridden>>().toEqualTypeOf<{ readonly "1": string }>();
    expect(NumOverridden.decode({ "1": "ok" })).toStrictEqual({ "1": "ok" });

    // 新字段与已有字段的外部键名碰撞时立即抛 RangeError
    expect(() =>
      BaseUser.extend({
        registeredAt: isoDateTime().alias("created_at"),
      }),
    ).toThrow(RangeError);
  });

  test("partial 支持全量与指定字段可选化，保留外部别名并移除创建期默认值避免覆盖", () => {
    const WithDefault = BaseUser.extend({
      status: literal("active", "archived").default("active").alias("account_status"),
    });

    const FullPatch = WithDefault.partial();
    expect(FullPatch.decode({})).toStrictEqual({});
    expect(FullPatch.decode({ created_at: "2026-11-09T00:00:00.000Z" })).toStrictEqual({
      createdAt: new Date("2026-11-09T00:00:00.000Z"),
    });
    expect(FullPatch.encode({ status: "archived" })).toStrictEqual({ account_status: "archived" });

    expectTypeOf<InferData<typeof FullPatch>>().toEqualTypeOf<{
      readonly id?: string | undefined;
      readonly name?: string | undefined;
      readonly role?: "admin" | "member" | undefined;
      readonly createdAt?: Date | undefined;
      readonly bio?: string | undefined;
      readonly status?: "active" | "archived" | undefined;
    }>();

    const SelectivePatch = BaseUser.partial("name", "createdAt");
    expect(SelectivePatch.decode({ id: "u-1", role: "member" })).toStrictEqual({
      id: "u-1",
      role: "member",
    });

    // @ts-expect-error 不存在的字段名在编译期与定义期均被拒绝
    expect(() => BaseUser.partial("missing")).toThrow(RangeError);
  });

  test("Alias 支持超长字段名尾递归推导（无 TS2589）且非 ASCII 字符在编译期与运行期完全一致", () => {
    const LongAndUnicodeModel = Model.define({
      alias: Alias.snakeCase,
      fields: {
        ÜserId: string(),
        primaryOrganizationBillingSubscriptionRenewalNotificationWebhookEndpointUrl: string(),
      },
    });

    const sample = LongAndUnicodeModel.decode({
      Üser_id: "u-1",
      primary_organization_billing_subscription_renewal_notification_webhook_endpoint_url:
        "https://example.com/hook",
    });
    expect(LongAndUnicodeModel.encode(sample)).toStrictEqual({
      Üser_id: "u-1",
      primary_organization_billing_subscription_renewal_notification_webhook_endpoint_url:
        "https://example.com/hook",
    });

    const HeaderModel = Model.define({
      alias: Alias.kebabCase,
      fields: { traceId: string(), clientVersion: string() },
    });
    expect(HeaderModel.encode({ traceId: "t-1", clientVersion: "1.0" })).toStrictEqual({
      "trace-id": "t-1",
      "client-version": "1.0",
    });

    const UpperAlias = Alias.define((key) => key.toUpperCase());
    const EnvModel = Model.define({
      alias: UpperAlias,
      fields: { appPort: number() },
    });
    expect(EnvModel.decode({ APPPORT: 8080 })).toStrictEqual({ appPort: 8080 });

    expect(() =>
      Model.define({
        alias: Alias.snakeCase,
        fields: { userId: string(), user_id: string() },
      }),
    ).toThrow(RangeError);
  });

  test("strict 派生严格对象模型：解码遇到未声明外部键时报告 object.unknown_key，保留工厂与文档说明", () => {
    const StrictAccount = UserAccountModel.describe("Account entity").strict();
    expect(StrictAccount.strict()).toBe(StrictAccount);
    expect(Codec.inspect(StrictAccount)).toMatchObject({
      kind: "model",
      strict: true,
      description: "Account entity",
    });

    const valid = StrictAccount.parse({
      id: "u-1",
      name: "林舟",
      role: "admin",
      created_at: "2026-11-09T00:00:00.000Z",
    });
    expect(valid).toBeInstanceOf(UserAccount);

    const rejected = StrictAccount.safeParse({
      id: "u-1",
      name: "林舟",
      role: "admin",
      createdAt: "2026-11-09T00:00:00.000Z",
      typo_flag: true,
    });
    expect(rejected).toStrictEqual({
      ok: false,
      issues: [
        {
          path: ["created_at"],
          code: "object.missing_key",
          message: "Missing required field: created_at",
          params: { key: "created_at" },
        },
        {
          path: ["createdAt"],
          code: "object.unknown_key",
          message: "Unknown field: createdAt",
          params: { key: "createdAt" },
        },
        {
          path: ["typo_flag"],
          code: "object.unknown_key",
          message: "Unknown field: typo_flag",
          params: { key: "typo_flag" },
        },
      ],
    });
  });

  test("对模型调用 check 时自动将声明字段路径双向翻译为 DTO 外部键与模型内部键", () => {
    const PasswordReset = Model.define({
      alias: Alias.snakeCase,
      fields: {
        newPassword: string().minLength(6),
        confirmPassword: string().minLength(6),
      },
    }).check((data, context) => {
      if (data.newPassword !== data.confirmPassword) {
        context.issue({
          code: "password.mismatch",
          message: "Passwords do not match",
          path: ["confirmPassword"],
        });
      }
    });

    expect(
      PasswordReset.safeDecode({
        new_password: "secret-1",
        confirm_password: "secret-2",
      }),
    ).toStrictEqual({
      ok: false,
      issues: [
        {
          path: ["confirm_password"],
          code: "password.mismatch",
          message: "Passwords do not match",
        },
      ],
    });

    expect(
      PasswordReset.safeEncode({
        newPassword: "secret-1",
        confirmPassword: "secret-2",
      }),
    ).toStrictEqual({
      ok: false,
      issues: [
        {
          path: ["confirmPassword"],
          code: "password.mismatch",
          message: "Passwords do not match",
        },
      ],
    });
  });
});

describe("Model.union", () => {
  const TextBlock = Model.define({
    fields: {
      kind: literal("text").alias("block_type"),
      body: string().trim().nonEmpty(),
    },
  });

  let discriminatorGetterCalls = 0;

  class ImageBlockEntity {
    readonly #url: string;
    constructor(data: { readonly kind: "image"; readonly url: string }) {
      this.#url = data.url;
    }
    get kind(): "image" {
      discriminatorGetterCalls += 1;
      return "image";
    }
    get url(): string {
      return this.#url;
    }
  }

  const ImageBlock = Model.define({
    fields: {
      kind: literal("image").alias("block_type"),
      url: string().nonEmpty().alias("image_url"),
    },
  }).withFactory((data) => new ImageBlockEntity(data));

  const ContentBlock = Model.union("kind", [TextBlock, ImageBlock]);

  test("按标签 O(1) 双向分发普通模型与工厂实例，编码端对原型判别 getter 严格只读取 1 次", () => {
    const Blocks = arrayOf(ContentBlock);
    const decoded = Blocks.decode([
      { block_type: "text", body: "  正文段落  " },
      { block_type: "image", image_url: "https://example.com/a.png" },
    ]);

    expect(decoded[0]).toStrictEqual({ kind: "text", body: "正文段落" });
    expect(decoded[1]).toBeInstanceOf(ImageBlockEntity);

    discriminatorGetterCalls = 0;
    expect(Blocks.encode(decoded)).toStrictEqual([
      { block_type: "text", body: "正文段落" },
      { block_type: "image", image_url: "https://example.com/a.png" },
    ]);
    expect(discriminatorGetterCalls).toBe(1);

    expectTypeOf<InferValue<typeof ContentBlock>>().toEqualTypeOf<
      InferModel<typeof TextBlock> | ImageBlockEntity
    >();
    expectTypeOf<InferEncoded<typeof ContentBlock>>().toEqualTypeOf<
      InferDTO<typeof TextBlock> | InferDTO<typeof ImageBlock>
    >();

    // 数值标签 -0 与 0 统一归一
    const ZeroTag = Model.define({ fields: { code: literal(-0), ok: literal(true) } });
    const OneTag = Model.define({ fields: { code: literal(1), ok: literal(false) } });
    const NumUnion = Model.union("code", [ZeroTag, OneTag]);
    expect(NumUnion.decode({ code: -0 as 0, ok: true })).toStrictEqual({ code: 0, ok: true });
    expect(NumUnion.encode({ code: -0 as 0, ok: true })).toStrictEqual({ code: 0, ok: true });
  });

  test("精确定位缺失标签、非法标签及命中分支内部字段的错误路径", () => {
    expect(ContentBlock.safeParse({})).toMatchObject({
      ok: false,
      issues: [{ path: ["block_type"], code: "object.missing_key" }],
    });

    expect(ContentBlock.safeParse({ block_type: "video" })).toMatchObject({
      ok: false,
      issues: [{ path: ["block_type"], code: "union.unknown_tag" }],
    });

    expect(ContentBlock.safeDecode({ block_type: "image", image_url: "" })).toMatchObject({
      ok: false,
      issues: [{ path: ["image_url"], code: "string.min_length" }],
    });

    expect(ContentBlock.safeDump({})).toMatchObject({
      ok: false,
      issues: [{ path: ["kind"], code: "object.missing_key" }],
    });

    expect(ContentBlock.safeDump({ kind: "video" })).toMatchObject({
      ok: false,
      issues: [{ path: ["kind"], code: "union.unknown_tag" }],
    });
  });

  test("定义期拒绝重复标签、可选判别键、不一致外部名或非常量判别规则", () => {
    const DuplicateText = Model.define({
      fields: { kind: literal("text").alias("block_type"), note: number() },
    });
    expect(() => Model.union("kind", [TextBlock, DuplicateText])).toThrow(RangeError);

    const InconsistentSource = Model.define({
      fields: { kind: literal("quote"), quote: string() },
    });
    expect(() => Model.union("kind", [TextBlock, InconsistentSource])).toThrow(RangeError);

    const OptionalTag = Model.define({
      fields: { kind: literal("quote").alias("block_type").optional() },
    });
    // @ts-expect-error 可选判别键在编译期与定义期均被拒绝
    expect(() => Model.union("kind", [TextBlock, OptionalTag])).toThrow(RangeError);

    const MissingTag = Model.define({
      fields: { title: string() },
    });
    // @ts-expect-error 缺少判别键的模型在编译期与定义期均被拒绝
    expect(() => Model.union("kind", [TextBlock, MissingTag])).toThrow(RangeError);

    const DynamicTag = Model.define({
      fields: { kind: string().alias("block_type") },
    });
    expect(() => Model.union("kind", [TextBlock, DynamicTag])).toThrow(TypeError);
  });
});
