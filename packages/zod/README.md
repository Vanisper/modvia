# @modvia/zod

Modvia 官方 Zod v4 双向生态桥接包，将对称 Zod Schema 与双向 `z.codec` 转换为标准 Modvia `Codec`。

`modvia` 核心包保持零运行时依赖，本包仅依赖 `modvia/codec` 内核并通过 `peerDependencies` 对接公开的 `zod/v4/core` 协议（同时兼容 `"zod"` 与轻量 `"zod/mini"`）。

## 安装

```sh
pnpm add modvia @modvia/zod zod
```

## 快速上手

### 桥接对称校验规则与模型字段修饰

`zodCodec(schema)` 返回标准 `Codec<Output, Input>`（完整具备 `parse` / `dump` 与双端不变强契约 `decode` / `encode`），可直接接入 `Model.define`、`.alias()`、`.optional()`、`.default()`、`.brand()` 与 `@modvia/json-schema`：

```ts
import { zodCodec } from "@modvia/zod";
import { Alias, Model } from "modvia";
import { z } from "zod";

const Contact = Model.define({
  alias: Alias.snakeCase,
  fields: {
    primaryEmail: zodCodec(z.email().describe("Primary contact email")),
    backupEmails: zodCodec(z.array(z.email()).min(1)).optional(),
  },
});

const contact = Contact.parse({
  primary_email: "ops@example.com",
  backup_emails: ["team@example.com"],
});
// { primaryEmail: "ops@example.com", backupEmails: ["team@example.com"] }

const dto = Contact.encode(contact);
// { primary_email: "ops@example.com", backup_emails: ["team@example.com"] }
```

### 桥接 Zod v4 双向 `z.codec`

当需要在同一规则内使用 Zod v4 的跨类型双向编解码器（如 `z.codec`、`z.stringbool`）时，`zodCodec` 自动连通正向 `safeParse` 与反向 `safeEncode`，完整推导 `Codec<Output, Input>` 类型：

```ts
import { zodCodec } from "@modvia/zod";
import { Alias, Model, string } from "modvia";
import { z } from "zod";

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
  },
});
```

### 兼容 `zod/mini`

底层直接对接公开的 `"zod/v4/core"` 协议，无需引入完整版 Zod 类包装即可使用 `"zod/mini"`（包括通过 `zMini.describe(...)` 注册到 `globalRegistry` 的说明文本）：

```ts
import { zodCodec } from "@modvia/zod";
import * as zMini from "zod/mini";

const UuidCodec = zodCodec(zMini.uuid().check(zMini.describe("Mini UUID")));
```

## 双向收敛守卫、元数据与错误协议

遵循 Modvia 的三段式双向收敛原则，`zodCodec` 对不可逆或非对称规则执行严格守卫：

- **编译期与定义期可逆性守卫**：
  - 编译期通过公开导出的 `ReversibleZodSchema<S>`（基于 `input<S>` / `output<S>`）拦截顶层隐式 `unknown` 强转（如 `z.coerce.*` 与 `z.preprocess()`），同时放行显式对称的 `z.unknown()` / `z.any()`；
  - 定义期递归穿透对象（含 Symbol 属性键）、数组、元组、字典、集合、联合、交集、`z.lazy(...)` 以及 `checks`（如 `z.property(...)` 与 `z.properties(...)`），对单向 `.transform()` / `z.preprocess()` / `z.success()`、隐式 `z.coerce.*`、破坏往返收敛的内层 `.default()` / `.prefault()`（默认值请统一在 `zodCodec(schema).default(...)` 上声明）、吞错 `.catch()`、`z.function()` 与 `z.promise()` 立即抛出 `TypeError`；
  - 执行期遇到异步精化（`async refine`）或不可编码节点时立即抛出 `TypeError`。
- **双端零值归一（`-0 → 0`）**：解码与编码结果中的 `-0`（含嵌套数组、普通对象与 `z.readonly` 冻结结构）统一规范化为 `+0`，与 Modvia 全库零值语义严格对齐。
- **自动提取描述与双侧 JSON Schema 元数据**：自动读取 Schema 自身或 `globalRegistry` 中的 `description`，并通过 `zod/v4/core` 的 `toJSONSchema` 生成 `encodedSchema`（`io: "input"`）与 `decodedSchema`（`io: "output"`），可直接配合 `@modvia/json-schema` 导出完整结构约束。
- **错误码、路径与结构化参数透传**：Zod 校验产生的每条 `$ZodIssue` 均保留完整子路径，将错误码映射为 `zod.<issue.code>`（如 `zod.invalid_type`、`zod.invalid_format`、`zod.too_small`），并自动提取安全原始值字段作为冻结的 `issue.params`。
