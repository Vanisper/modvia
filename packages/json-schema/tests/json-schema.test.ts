import {
  Alias,
  arrayOf,
  bigint,
  boolean,
  Codec,
  int,
  isoDateTime,
  literal,
  Model,
  number,
  recordOf,
  string,
  tupleOf,
  unknown,
} from "modvia";
import { email, isoTime, jsonOf, url, uuid } from "modvia/formats";
import { describe, expect, expectTypeOf, test } from "vite-plus/test";
import { toJsonSchema, withJsonSchema, type StandardJSONSchemaV1 } from "../src/index.ts";

describe("@modvia/json-schema — toJsonSchema & withJsonSchema", () => {
  test("按 DTO 与 Data 双视角导出模型 Schema：非 strict 模型默认省略 additionalProperties，trim 在 DTO 侧不提前收紧长度与词法", () => {
    const User = Model.define({
      alias: Alias.snakeCase,
      fields: {
        userId: uuid().describe("Primary user UUID"),
        emailAddress: email().trim().lowercase(),
        username: string()
          .trim()
          .minLength(3)
          .maxLength(20)
          .pattern(/^[a-z0-9_]+$/),
        age: int().nonNegative().max(150).optional().describe("Age in years"),
        score: number().nonNegative().max(100).default(60),
        role: literal("admin", "member").alias("account_role"),
        active: boolean(),
        nickname: string().nullable(),
        createdAt: isoDateTime(),
        extraMeta: unknown().optional(),
      },
    }).describe("User profile contract");

    // 非 strict 模型默认不发 additionalProperties: false，与运行时默认忽略多余键对齐；
    // 带对称 .trim() 的字段在 DTO 侧仅约束 { type: "string" }，避免拒绝含首尾空白但裁剪后合法的入参
    const dtoSchema = toJsonSchema(User);
    expect(dtoSchema).toStrictEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      description: "User profile contract",
      properties: {
        user_id: { type: "string", format: "uuid", description: "Primary user UUID" },
        email_address: { type: "string" },
        username: { type: "string" },
        age: { type: "integer", minimum: 0, maximum: 150, description: "Age in years" },
        score: { type: "number", minimum: 0, maximum: 100 },
        account_role: { type: "string", enum: ["admin", "member"] },
        active: { type: "boolean" },
        nickname: {
          anyOf: [{ type: "string" }, { type: "null" }],
        },
        created_at: { type: "string", format: "date-time" },
        extra_meta: {},
      },
      // score 带 default，DTO 入参侧可省略，故不在 required 中
      required: [
        "user_id",
        "email_address",
        "username",
        "account_role",
        "active",
        "nickname",
        "created_at",
      ],
    });

    // Data 侧值已完成对称 trim 规范化，完整导出 format / minLength / maxLength / pattern 与默认字段必填性
    const dataSchema = toJsonSchema(User, { side: "data", includeSchemaUri: false });
    expect(dataSchema).toStrictEqual({
      type: "object",
      description: "User profile contract",
      properties: {
        userId: { type: "string", format: "uuid", description: "Primary user UUID" },
        emailAddress: { type: "string", format: "email", maxLength: 254 },
        username: {
          type: "string",
          minLength: 3,
          maxLength: 20,
          pattern: "^[a-z0-9_]+$",
        },
        age: { type: "integer", minimum: 0, maximum: 150, description: "Age in years" },
        score: { type: "number", minimum: 0, maximum: 100 },
        role: { type: "string", enum: ["admin", "member"] },
        active: { type: "boolean" },
        nickname: {
          anyOf: [{ type: "string" }, { type: "null" }],
        },
        createdAt: {},
        extraMeta: {},
      },
      required: [
        "userId",
        "emailAddress",
        "username",
        "score",
        "role",
        "active",
        "nickname",
        "createdAt",
      ],
    });
  });

  test("支持容器、多态联合、双向管道及 OpenAPI 3.0 / Draft-07 诚实方言边界", () => {
    const TextBlock = Model.define({
      fields: {
        kind: literal("text").alias("block_type"),
        body: string().nonEmpty(),
      },
    }).strict();
    const LinkBlock = Model.define({
      fields: {
        kind: literal("link").alias("block_type"),
        href: url().https().nullable(),
      },
    }).strict();
    const Block = Model.union("kind", [TextBlock, LinkBlock]);

    // OpenAPI 3.0：内联对象分支不发射仅限 $ref 的 discriminator，url().https() 同步导出协议 pattern
    const openApiSchema = toJsonSchema(Block, { target: "openapi-3.0" });
    expect(openApiSchema).toStrictEqual({
      oneOf: [
        {
          type: "object",
          properties: {
            block_type: { type: "string", enum: ["text"] },
            body: { type: "string", minLength: 1 },
          },
          required: ["block_type", "body"],
          additionalProperties: false,
        },
        {
          type: "object",
          properties: {
            block_type: { type: "string", enum: ["link"] },
            href: {
              type: "string",
              format: "uri",
              pattern: "^(?:[hH][tT][tT][pP][sS]://[^/\\\\\\s])",
              nullable: true,
            },
          },
          required: ["block_type", "href"],
          additionalProperties: false,
        },
      ],
    });

    // Draft-2020-12 与 Draft-07 支持位置元组，OpenAPI 3.0 诚实抛 TypeError 拒绝有损退化
    const Pair = tupleOf(string(), int().min(1));
    expect(toJsonSchema(Pair, { includeSchemaUri: false })).toStrictEqual({
      type: "array",
      prefixItems: [{ type: "string" }, { type: "integer", minimum: 1 }],
      minItems: 2,
      maxItems: 2,
    });
    expect(toJsonSchema(Pair, { target: "draft-07" })).toStrictEqual({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "array",
      items: [{ type: "string" }, { type: "integer", minimum: 1 }],
      minItems: 2,
      maxItems: 2,
      additionalItems: false,
    });
    expect(() => toJsonSchema(Pair, { target: "openapi-3.0" })).toThrow(TypeError);

    // OpenAPI 3.0 下 null 字面量与无 type 联合的 nullable 安全表示为合法 Schema，绝不产出孤立 { nullable: true }
    expect(toJsonSchema(literal("a", "b").nullable(), { target: "openapi-3.0" })).toStrictEqual({
      type: "string",
      enum: ["a", "b", null],
      nullable: true,
    });
    const NullOnly = toJsonSchema(literal(null), { target: "openapi-3.0" });
    expect(NullOnly).not.toStrictEqual({ nullable: true });
    expect(
      toJsonSchema(Codec.union(string(), int()).nullable(), { target: "openapi-3.0" }),
    ).not.toHaveProperty("nullable");

    // isoTime 导出精确 24 小时时钟 pattern（不发要求时区后缀的 RFC 3339 format: "time"）
    const clockSchema = toJsonSchema(isoTime(), { includeSchemaUri: false });
    expect(clockSchema).toMatchObject({ type: "string" });
    expect(clockSchema).not.toHaveProperty("format");
    expect(new RegExp(clockSchema.pattern as string).test("23:59:59.123")).toBe(true);
    expect(new RegExp(clockSchema.pattern as string).test("24:00:00")).toBe(false);

    // 含 JSON Schema 不支持的正则 flags（如 /i 与 ES2024 /v）在非 strict 下省略 pattern，strict 下抛 TypeError
    expect(toJsonSchema(string().pattern(/^[a-z]+$/i), { includeSchemaUri: false })).toStrictEqual({
      type: "string",
    });
    expect(() => toJsonSchema(string().pattern(/^[a-z]+$/i), { strict: true })).toThrow(TypeError);
    expect(() =>
      toJsonSchema(string().pattern(new RegExp("^[a-z]+$", "v")), { strict: true }),
    ).toThrow(TypeError);

    // 混合整数与浮点数字面量统一归并为 type: "number"，OpenAPI 3.0 下可正常折叠 nullable
    expect(toJsonSchema(literal(1, 1.5).nullable(), { target: "openapi-3.0" })).toStrictEqual({
      type: "number",
      enum: [1, 1.5, null],
      nullable: true,
    });

    // OpenAPI 3.0 下字面量与 .or 键名的 recordOf 导出独立属性拷贝，非字面量键在 strict 下抛 TypeError
    const OrLocaleMap = recordOf(literal("zh").or("en"), arrayOf(string()));
    const openApiLocale = toJsonSchema(OrLocaleMap, { target: "openapi-3.0" });
    expect(openApiLocale).toStrictEqual({
      type: "object",
      properties: {
        zh: { type: "array", items: { type: "string" } },
        en: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    });
    expect((openApiLocale.properties as Record<string, unknown>).zh).not.toBe(
      (openApiLocale.properties as Record<string, unknown>).en,
    );
    expect(() =>
      toJsonSchema(recordOf(uuid(), string()), { target: "openapi-3.0", strict: true }),
    ).toThrow(TypeError);

    // 数组长度、开区间数值及 OpenAPI 3.0 exclusiveMinimum 布尔转换
    const Bounded = arrayOf(string()).nonEmpty().maxLength(5);
    expect(toJsonSchema(Bounded, { includeSchemaUri: false })).toStrictEqual({
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 5,
    });

    const OpenRatio = number().positive().lt(1);
    expect(toJsonSchema(OpenRatio, { includeSchemaUri: false })).toStrictEqual({
      type: "number",
      exclusiveMinimum: 0,
      exclusiveMaximum: 1,
    });
    expect(toJsonSchema(OpenRatio, { target: "openapi-3.0" })).toStrictEqual({
      type: "number",
      minimum: 0,
      exclusiveMinimum: true,
      maximum: 1,
      exclusiveMaximum: true,
    });

    const LocaleMap = recordOf(literal("zh", "en"), string());
    expect(toJsonSchema(LocaleMap, { includeSchemaUri: false })).toStrictEqual({
      type: "object",
      propertyNames: { type: "string", enum: ["zh", "en"] },
      additionalProperties: { type: "string" },
    });

    const JsonTextBlock = jsonOf(TextBlock);
    expect(toJsonSchema(JsonTextBlock, { side: "dto", includeSchemaUri: false })).toStrictEqual({
      type: "string",
    });
    expect(toJsonSchema(JsonTextBlock, { side: "data", includeSchemaUri: false })).toMatchObject({
      type: "object",
      required: ["kind", "body"],
      additionalProperties: false,
    });

    const Flex = Codec.union(int(), literal("auto", false));
    expect(toJsonSchema(Flex, { includeSchemaUri: false })).toStrictEqual({
      anyOf: [{ type: "integer" }, { enum: ["auto", false] }],
    });

    // 标量 .fromString() 在 DTO 侧输出十进制字符串 pattern，在 Data 侧输出数值类型
    const PortText = int().positive().max(65535).fromString();
    expect(toJsonSchema(PortText, { side: "dto", includeSchemaUri: false })).toStrictEqual({
      type: "string",
      pattern: "^[+-]?\\d+$",
    });
    const FloatText = number().fromString();
    const floatDtoSchema = toJsonSchema(FloatText, { side: "dto", includeSchemaUri: false });
    expect(new RegExp(floatDtoSchema.pattern as string).test("-12.5e3")).toBe(true);
    expect(new RegExp(floatDtoSchema.pattern as string).test("0x10")).toBe(false);

    expect(toJsonSchema(PortText, { side: "data", includeSchemaUri: false })).toStrictEqual({
      type: "integer",
      exclusiveMinimum: 0,
      maximum: 65535,
    });

    // 原生 bigint 在 strict 模式下报 TypeError，切换 .fromString() 后在 DTO 侧可无损输出字符串 Schema
    expect(() => toJsonSchema(bigint(), { strict: true })).toThrow(TypeError);
    expect(
      toJsonSchema(bigint().positive().fromString(), { strict: true, includeSchemaUri: false }),
    ).toStrictEqual({
      type: "string",
      pattern: "^[+-]?\\d+$",
    });
    expect(() =>
      toJsonSchema(bigint().positive().fromString(), { side: "data", strict: true }),
    ).toThrow(TypeError);
  });

  test("自动检测 Codec.lazy 自引用递归环（兼容 withJsonSchema 包装身份），并在 openapi-3.0 下诚实拦截本地 $defs", () => {
    interface CategoryData {
      readonly id: string;
      readonly children: CategoryData[];
    }
    interface CategoryDTO {
      id: string;
      sub_items: CategoryDTO[];
    }

    const Category: Model<CategoryData, CategoryDTO> = Model.define({
      fields: {
        id: string(),
        children: arrayOf(Codec.lazy(() => Category))
          .alias("sub_items")
          .describe("Child categories"),
      },
    }).describe("Category tree node");

    expect(toJsonSchema(Category, { includeSchemaUri: false })).toStrictEqual({
      $ref: "#/$defs/def_0",
      $defs: {
        def_0: {
          type: "object",
          description: "Category tree node",
          properties: {
            id: { type: "string" },
            sub_items: {
              type: "array",
              description: "Child categories",
              items: { $ref: "#/$defs/def_0" },
            },
          },
          required: ["id", "sub_items"],
        },
      },
    });

    // withJsonSchema 包装后的递归根节点仍映射回同一底层身份，仅生成单份 def_0
    expect(toJsonSchema(withJsonSchema(Category), { includeSchemaUri: false })).toStrictEqual(
      toJsonSchema(Category, { includeSchemaUri: false }),
    );

    // OpenAPI 3.0 单文档模式不支持本地 $defs / definitions，显式抛 TypeError
    expect(() => toJsonSchema(Category, { target: "openapi-3.0" })).toThrow(TypeError);

    expect(toJsonSchema(Category, { target: "draft-07", includeSchemaUri: false })).toMatchObject({
      $ref: "#/definitions/def_0",
      definitions: {
        def_0: {
          type: "object",
          properties: {
            sub_items: { items: { $ref: "#/definitions/def_0" } },
          },
        },
      },
    });

    interface LinkedNodeData {
      readonly id: string;
      readonly next: LinkedNodeData | null;
    }
    interface LinkedNodeDTO {
      id: string;
      next: LinkedNodeDTO | null;
    }
    const LinkedNode: Model<LinkedNodeData, LinkedNodeDTO> = Model.define({
      fields: {
        id: string(),
        next: Codec.lazy(() => LinkedNode.nullable()),
      },
    });
    expect(toJsonSchema(LinkedNode, { includeSchemaUri: false })).toStrictEqual({
      $ref: "#/$defs/def_0",
      $defs: {
        def_0: {
          type: "object",
          properties: {
            id: { type: "string" },
            next: {
              anyOf: [{ $ref: "#/$defs/def_0" }, { type: "null" }],
            },
          },
          required: ["id", "next"],
        },
      },
    });
  });

  test("withJsonSchema 挂载 StandardJSONSchemaV1 协议，.brand() 返回新鲜纯净实例，且安全隔离 __proto__ 键与自定义 Schema 深拷贝", () => {
    const Task = withJsonSchema(
      Model.define({
        alias: Alias.snakeCase,
        fields: {
          taskId: uuid(),
          done: boolean().default(false),
        },
      }),
    );

    function acceptStandardJson<I, O>(schema: StandardJSONSchemaV1<I, O>) {
      return schema["~standard"].jsonSchema;
    }

    const converter = acceptStandardJson(Task);
    const BrandedTask = Task.brand<"VerifiedTask">();
    expect(BrandedTask).not.toBe(Task);
    expect("jsonSchema" in BrandedTask["~standard"]).toBe(false);

    expectTypeOf(Task.parse({ task_id: "550e8400-e29b-41d4-a716-446655440000" })).toEqualTypeOf<{
      readonly taskId: string;
      readonly done: boolean;
    }>();

    expect(converter.input({ target: "draft-2020-12" })).toMatchObject({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      required: ["task_id"],
    });
    expect(converter.output({ target: "draft-2020-12" })).toMatchObject({
      type: "object",
      required: ["taskId", "done"],
    });
    expect(() => converter.input({ target: "draft-04" })).toThrow(RangeError);

    expect(
      arrayOf(Task).parse([{ task_id: "550e8400-e29b-41d4-a716-446655440000" }]),
    ).toStrictEqual([{ taskId: "550e8400-e29b-41d4-a716-446655440000", done: false }]);

    const PortWithSchema = withJsonSchema(int().min(1).max(65535));
    expect(PortWithSchema["~standard"].jsonSchema.input({ target: "draft-2020-12" })).toMatchObject(
      { type: "integer", minimum: 1, maximum: 65535 },
    );
    expect(PortWithSchema.fromString().decode("8080")).toBe(8080);

    // 链式派生返回未包装的新实例，静态类型与运行时一致地不再携带 ~standard.jsonSchema
    const DescribedPort = PortWithSchema.describe("TCP port");
    expect("jsonSchema" in DescribedPort["~standard"]).toBe(false);
    const checkStrippedJsonSchema = () => {
      // @ts-expect-error 派生后的新实例尚未再次调用 withJsonSchema，不虚假保留 jsonSchema 属性
      return DescribedPort["~standard"].jsonSchema;
    };
    void checkStrippedJsonSchema;

    // describe 与 fromString 换序在 DTO 与 Data 两侧导出完全一致的 Schema
    const DescribedPortA = int().min(1).describe("TCP port").fromString();
    const DescribedPortB = int().fromString().min(1).describe("TCP port");
    expect(toJsonSchema(DescribedPortA, { side: "dto", includeSchemaUri: false })).toStrictEqual(
      toJsonSchema(DescribedPortB, { side: "dto", includeSchemaUri: false }),
    );
    expect(toJsonSchema(DescribedPortA, { side: "dto", includeSchemaUri: false })).toMatchObject({
      type: "string",
      description: "TCP port",
    });

    // Model.strict() 与显式 additionalProperties 选项优先级契约
    const LooseModel = Model.define({ fields: { a: string() } });
    const StrictModel = LooseModel.strict();
    expect(toJsonSchema(LooseModel, { includeSchemaUri: false })).not.toHaveProperty(
      "additionalProperties",
    );
    expect(
      toJsonSchema(LooseModel, { additionalProperties: false, includeSchemaUri: false }),
    ).toMatchObject({ additionalProperties: false });
    expect(
      toJsonSchema(StrictModel, { additionalProperties: true, includeSchemaUri: false }),
    ).toMatchObject({ additionalProperties: false });

    // ["__proto__"] 字段在生成的 properties 上保留为真实自有数据属性，不污染原型
    const ProtoModel = Model.define({
      fields: { ["__proto__"]: string() },
    });
    const protoSchema = toJsonSchema(ProtoModel, { includeSchemaUri: false });
    const props = protoSchema.properties as Record<string, unknown>;
    expect(Object.hasOwn(props, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(props)).toBe(Object.prototype);

    // custom encodedSchema / decodedSchema 输出前执行深拷贝，外部原地修改不污染描述符内部缓存
    const CustomWithNested = Codec.define<string, string>({
      decode: (s) => String(s),
      encode: (s) => String(s),
      descriptor: {
        kind: "custom",
        encodedSchema: { type: "string", enum: ["x", "y"] },
      },
    });
    const firstExport = toJsonSchema(CustomWithNested, { includeSchemaUri: false });
    (firstExport.enum as string[]).push("mutated");
    const secondExport = toJsonSchema(CustomWithNested, { includeSchemaUri: false });
    expect(secondExport).toStrictEqual({ type: "string", enum: ["x", "y"] });

    // strict 模式下拒绝无元数据的不透明自定义 Codec
    const Opaque = Codec.define<number, string>({
      decode: (s) => Number(s),
      encode: (n) => String(n),
    });
    expect(toJsonSchema(Opaque, { includeSchemaUri: false })).toStrictEqual({});
    expect(() => toJsonSchema(Opaque, { strict: true })).toThrow(TypeError);
  });
});
