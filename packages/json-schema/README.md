# @modvia/json-schema

Modvia 官方双向 JSON Schema 与 OpenAPI 3.0 导出包，原生支持 `StandardJSONSchemaV1` 协议。

基于 Modvia「执行闭包与只读结构描述符分离」架构，核心包在运行时保持零解释器负担，本包仅依赖 `modvia/codec` 的公开契约（`Codec.inspect`、`Field.is`、`Codec.extendStandard`）按需生成外部 DTO 或内部业务数据的标准 Schema。

## 安装

```sh
pnpm add modvia @modvia/json-schema
```

## 快速上手

### 导出外部 DTO 与内部 Data 双视角 Schema

`toJsonSchema` 默认采用 `side: "dto"`，忠实将模型的 `alias` 键映射、`.describe()` 文档说明、字符串格式规则以及 `.default()` 可选入参规则投影为外部协议 Schema：

```ts
import { toJsonSchema } from "@modvia/json-schema";
import { Alias, int, isoDateTime, literal, Model, string } from "modvia";
import { email, uuid } from "modvia/formats";

const User = Model.define({
  alias: Alias.snakeCase,
  fields: {
    userId: uuid().describe("Primary user UUID"),
    contactEmail: email().trim().lowercase(),
    username: string().minLength(3).maxLength(20),
    nickname: string().nullable(),
    role: literal("admin", "member").default("member"),
    seatQuota: int().positive().max(100),
    createdAt: isoDateTime(),
  },
}).describe("User profile contract");

// 1. 默认导出外部传输契约（DTO 侧：snake_case 键名、description、date-time 字符串、role 在入参侧非必填）
const dtoSchema = toJsonSchema(User);

// 2. 导出 OpenAPI 3.0 组件 Schema（省略 $schema，单类型 nullable 折叠为 nullable: true）
const openApiSchema = toJsonSchema(User, { target: "openapi-3.0" });

// 3. 导出内部领域数据契约（Data 侧：内部驼峰键名，带 default 的字段列入 required，可设 includeSchemaUri: false 省略 $schema）
const dataSchema = toJsonSchema(User, { side: "data", includeSchemaUri: false });
```

### 对接 `StandardJSONSchemaV1` 全栈与 AI 工具生态

`withJsonSchema` 在完整保留原 `Codec` / `Model` 全部方法与可组合性的同时，向 `"~standard"` 挂载 `jsonSchema: { input, output }`（支持通过 `options.libraryOptions` 透传 `strict`、`includeSchemaUri`、`additionalProperties` 等选项），可直接接入支持 Standard JSON Schema 的 OpenAPI 路由、RPC 框架与 AI Tool / MCP SDK：

```ts
import { withJsonSchema } from "@modvia/json-schema";

const PublicUser = withJsonSchema(User);

// 框架自动读取入参与出参 JSON Schema
const inputSchema = PublicUser["~standard"].jsonSchema.input({ target: "draft-2020-12" });
const outputSchema = PublicUser["~standard"].jsonSchema.output({ target: "draft-2020-12" });

// 原模型的解析、编码与自引用递归识别身份完整保留（继续链式派生的新实例不继承旧 jsonSchema 扩展）
const parsed = PublicUser.parse(rawPayload);
```

## 特性与诚实边界

- **多规范版本目标（`target`）**：
  - `"draft-2020-12"`（默认）：位置元组使用 `prefixItems`，自引用递归定义置于 `$defs`。
  - `"draft-07"`：位置元组使用 `items` 数组配合 `additionalItems: false`，自引用递归定义置于 `definitions`。
  - `"openapi-3.0"`：
    - 自动省略顶层 `$schema`，单类型 `.nullable()` 折叠为 `nullable: true`（存在 `enum` 时同步补入 `null`，纯 `null` 与无 `type` 联合安全生成合法结构，绝不产出孤立 `{ nullable: true }`）；
    - `Model.union` 输出内联 `oneOf` 分支；
    - 位置元组 `tupleOf`、自引用递归本地 `$defs` 以及 `strict: true` 下的非字面量键 `recordOf` 因超出 OpenAPI 3.0 单 Schema 表达能力而显式抛出 `TypeError`。
- **与运行时严格对齐的细节语义**：
  - **对象未知键边界**：非 `.strict()` 模型默认省略 `additionalProperties`（与运行时默认忽略多余属性一致）；经 `Model.strict()` 派生或显式传入 `{ additionalProperties: false }` 时输出 `additionalProperties: false`（`Model.strict()` 始终优先于宽松选项）。
  - **对称 `trim` 双侧投影**：开启 `.trim()` 的字符串或邮箱在 `side: "dto"` 侧仅约束 `{ type: "string" }`（避免外部校验器误拒含首尾空白但裁剪后合法的入参），在 `side: "data"` 侧完整输出长度、正则与格式约束。
  - **时钟、协议与正则标志**：`isoTime()` 导出精确 24 小时时钟 `pattern`（不发要求时区后缀的 RFC 3339 `format: "time"`）；`url().protocols(...)` / `.https()` 导出大小写无关协议前缀 `pattern`；含 JSON Schema 不支持的正则标志（`/i`、`/m`、`/s`、`/v`）时在默认模式下省略 `pattern`，在 `strict: true` 下抛出 `TypeError`。
- **自定义原语描述符（`descriptor`）与严格模式（`strict`）**：自定义 `Codec.define` 可通过 `descriptor: { kind: "custom", description?, encodedSchema?, decodedSchema? }` 分别声明双侧 Schema 片段（导出时自动深拷贝并按目标方言转换，防止外部原地修改污染内部描述符）；开启 `strict: true` 时，遇到未提供对应侧 Schema 的不透明规则或原生 `bigint` / `Date` 将立即抛出 `TypeError`。
