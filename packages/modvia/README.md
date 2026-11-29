# modvia

`modvia` 是零运行时依赖的 TypeScript 双向编解码与领域模型层库。通过一份字段声明即可同时完成运行时校验、DTO 键名映射、嵌套结构转换与反向序列化。

## 安装

```sh
pnpm add modvia
```

## 模块入口与分层导出

包提供三个职责分明、零外部依赖的子路径入口：

- `modvia`：面向业务应用的一站式主入口，导出领域模型主体（`Model`、`Alias`）、编解码核心（`Codec`、`Field`、`ValidationError`）、全部 0 阶原始标量（`string`、`number`、`int`、`bigint`、`boolean`、`literal`、`unknown`、`isoDateTime`）与 1 阶值容器（`arrayOf`、`tupleOf`、`recordOf`）。
- `modvia/codec`：零具体原语体积开销的纯粹编解码内核与扩展 SDK 入口，仅导出 `Codec`、`Field`、`ValidationError` 及扩展类型定义，供生态适配包（如 `@modvia/zod`）或独立自定义原语库消费。
- `modvia/formats`：按需 Tree-shaking 的领域格式与 JSON 文本原语（`uuid`、`email`、`url`、`ipv4`、`ipv6`、`isoDate`、`isoTime`、`jsonString`、`jsonOf` 及 `JsonValue` / `JsonCompatible`），不引入时零体积开销。

## 定义模型与双向转换

```ts
import { isoDateTime, literal, Model, string, type InferData, type InferDTO } from "modvia";

const Department = Model.define({
  fields: {
    id: string(),
    name: string().trim().nonEmpty(),
  },
});

const User = Model.define({
  fields: {
    id: string(),
    name: string().trim().nonEmpty(),
    role: literal("admin", "manager", "member"),
    createdAt: isoDateTime().alias("created_at"),
    department: Department,
  },
});

type UserData = InferData<typeof User>;
type UserDTO = InferDTO<typeof User>;

// 面向未知外部输入（unknown）：使用 parse 解析并剥离多余字段
const user = User.parse({
  id: "u-1",
  name: "  林舟  ",
  role: "manager",
  created_at: "2026-11-09T02:00:00+02:00",
  department: { id: "d-1", name: "研发部" },
  extra: "ignored",
});

// 面向已知契约往返（DTO ↔ UserData）：使用 encode / decode（动态来源亦可用 dump）
const dto: UserDTO = User.encode(user);
// {
//   id: "u-1",
//   name: "林舟",
//   role: "manager",
//   created_at: "2026-11-09T00:00:00.000Z",
//   department: { id: "d-1", name: "研发部" }
// }
```

- 解码只接受普通对象，默认忽略未声明的外部属性并返回全新普通业务数据对象（`InferData` 字段推导为静态 `readonly`）；调用 `User.strict()` 可派生遇到当前层未知属性即报 `object.unknown_key` 的单层严格模型（`strict` 与模型级 `alias` 策略在后续 `pick` / `omit` / `partial` / `extend` 派生时自动继承）。
- 编码端遵循一步规范化律：即使手工构造的业务对象带有未裁剪空白（如 `{ name: "  林舟  " }`），`encode` 也会先完成同类型规范化再校验长度/正则并写出规范 DTO。
- 嵌套模型本身就是标准 `Codec`，可直接作为字段、放入数组或继续调用 `.alias()` / `.optional()` / `.nullable()` / `.describe()`。

## 2×2 执行矩阵与错误处理

所有值级 `Codec` 与 `Model` 统一提供两组正交执行接口，并各自配备不抛异常的 `safe*` 判别结果变体（`Field` 纯粹表示对象属性槽位，若需单独执行其底层值规则请读取 `field.codec`）：

- **`parse(unknown)` / `dump(unknown)`（含 `safeParse` / `safeDump`）**：面向未知或动态边界输入（如原始 JSON 响应、未定型的表单草稿或中间件载荷），运行时验明正身并执行正向解析或反向输出。
- **`decode(Encoded)` / `encode(T)`（含 `safeDecode` / `safeEncode`）**：双端严格不变的强契约原语，在编译期锁死 `Encoded` 与业务类型 `T` 并提供字段补全，运行时仍完整执行零信任校验。

```ts
import { ValidationError } from "modvia";

const result = User.safeParse(payload);
if (!result.ok) {
  for (const issue of result.issues) {
    console.log(issue.path, issue.code, issue.message, issue.params);
  }
}

try {
  User.parse(payload);
} catch (error: unknown) {
  if (!ValidationError.is(error)) throw error;
  console.log(error.issues);
}
```

- 解码失败时，`issue.path` 使用外部 DTO 键名与数组下标（如 `[1, "created_at"]`）。
- 编码失败时，`issue.path` 使用模型业务键名与数组下标（如 `[1, "createdAt"]`）。
- 所有 `Codec` 与 `Model` 均内置 `StandardSchemaV1`（`~standard`），可直接传入支持 Standard Schema 的表单与服务端框架。

## 字段映射、哨兵值与容器原语

标量、容器与嵌套模型均支持不可变链式派生：

```ts
import { arrayOf, Model, number, string } from "modvia";

const SKU = string().trim().nonEmpty();

const Product = Model.define({
  fields: {
    sku: SKU.alias("product_code").describe("Unique product SKU"),
    stock: number().nonNegative().or("unlimited", "discontinued"),
    tags: arrayOf(string().nullable()).nonEmpty().alias("labels").optional(),
  },
});

const product = Product.decode({ product_code: " A-01 ", stock: "unlimited" });
// { sku: "A-01", stock: "unlimited" }

Product.encode({ ...product, tags: [null, "夏季"] });
// { product_code: "A-01", stock: "unlimited", labels: [null, "夏季"] }
```

- `string()`：通过 `.trim()`、`.minLength(n)`、`.maxLength(n)`、`.length(n)`、`.nonEmpty()`、`.pattern(re)` 链式派生；长度约束多次调用按区间交集单调收紧，内核始终先 `trim` 再守卫长度与正则；`.pattern()` 自动剥离全局 `g` 标志并拒绝粘滞 `y` 标志。
- `number()`、`int()` 与 `bigint()`：分别校验有限浮点数（双端 `-0 → 0` 归一）、安全整数（`-0 → 0`）与原生大整数，支持 `.min(n)`、`.max(n)`、`.gt(n)`、`.lt(n)`、`.positive()`、`.nonNegative()`、`.negative()`、`.nonPositive()` 单调区间交集收紧，定义期立即拦截空区间，并可通过 `.fromString()` 切换为严格收敛的字符串外部表示。
- `boolean()`：校验原生布尔值；调用 `.fromString()` 切换为布尔文本编解码器（`Codec<boolean, string>`），支持 `.tokens(truthy, falsy)` 与 `.caseSensitive()`。
- `literal(...values)`、`.or(...literals)` 与 `.nullable()`：接受有限标量字面量（`string | number | boolean | null`，定义期拒绝 `undefined`、`NaN`、`±Infinity` 并将 `-0` 归一为 `0`），编解码两端均按 `Object.is` 优先匹配。
- `.optional()`、`.required()` 与 `.default(provider)`：
  - `.optional()` 在解码与编码两端均将缺键与 `{ key: undefined }` 统一视为属性缺席并省略输出键（天然兼容 ES2022 `class` 可选属性、未填表单草稿与 `exactOptionalPropertyTypes`）；
  - `.default(provider)` 在解码缺键或值为 `undefined` 时填入默认值，回退值经底层 `Codec` 规范化与守卫校验（原生支持不可变原始值含 `bigint` 与 `unknown`，对象/数组/`Date` 等可变值必须传入工厂函数 `() => value`）。
- `arrayOf(elementCodec)`、`tupleOf(...codecs)` 与 `recordOf(...)`：分别编解码同构数组（支持长度区间交集方法）、定长异构元组与动态键字典；容器参数仅接受值级 `StandardCodec`。
- `.describe(description)`：在 `Codec`、`Field` 或 `Model` 上附加零运行时校验开销的静态文档说明，由 `@modvia/json-schema` 自动导出为 `"description"`。

## 领域格式、字符串标量介质与 JSON 文本编解码

查询参数、环境变量或大整数协议常以字符串承载数值与布尔标量，直接调用原始标量的 `.fromString()` 即可切换外部传输介质；`modvia/formats` 子路径则按需提供标准领域格式与严格 JSON 文本桥接：

```ts
import { Alias, bigint, boolean, int, Model, number } from "modvia";
import {
  email,
  ipv4,
  isoDate,
  jsonOf,
  jsonString,
  url,
  uuid,
  type JsonValue,
} from "modvia/formats";

const WebhookConfig = Model.define({
  alias: Alias.snakeCase,
  fields: {
    webhookId: uuid(), // 双端自动归一为小写 UUID
    notifyEmail: email().trim().lowercase(),
    callbackUrl: url().https(), // 严格校验宿主与协议白名单（或 .protocols("https", "http")）
    port: int().min(1).max(65535).fromString(), // string ↔ number（与区间方法顺序可交换）
    sampleRate: number().fromString().gt(0).max(1), // string ↔ number
    enabled: boolean().fromString().tokens(["YES", "1"], ["NO", "0"]), // string ↔ boolean
    snowflakeId: bigint().positive().fromString(), // string ↔ bigint
    allowIp: ipv4().optional(),
    expireDate: isoDate(), // 精确校验闰年与月日合法性的 YYYY-MM-DD
    rawMeta: jsonString().optional(), // string ↔ JsonValue（严格校验纯 JSON 树并归一 -0 → 0）
  },
});

// jsonOf(codec) 将外部类型满足 JsonCompatible 的 Codec 或 Model 包装为「JSON 文本 ↔ 业务对象」双向 Codec
const WebhookConfigJson = jsonOf(WebhookConfig);
const config = WebhookConfigJson.parse(rawJsonText);
const serializedText: string = WebhookConfigJson.encode(config);
const extraJson: JsonValue | undefined = config.rawMeta;
```

## 值精化、归一化、品牌类型与双向管道

围绕「变形（Morph）/ 归一化（Normalize）/ 精化（Refine）」三分原则，值级 `Codec` 提供完整的链式与静态组合能力：

```ts
import { Codec, int, isoDateTime, string, type Branded } from "modvia";

// 1. 幂等归一化 + 声明式精化 + 显式名义品牌（编码端仍保持纯净 string）
const Email = string()
  .trim()
  .normalize((s) => s.toLowerCase())
  .refine((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s), "email.invalid", "Expected a valid email")
  .brand<"Email">();

type EmailAddress = Branded<string, "Email">;

// 2. 过程式多问题检查（支持通过 context.issue 附加多条错误、相对子路径与冻结结构化 params）
const Port = int().check((n, ctx) => {
  if (n < 1 || n > 65535) {
    ctx.issue({
      code: "port.out_of_range",
      message: "Port must be between 1 and 65535",
      params: { min: 1, max: 65535 },
    });
  }
});

// 3. 双端中间类型严格对齐的双向管道串联（解码正向执行，编码逆向执行，保留下游自有值域方法）
const PositiveCount = string().trim().pipe(int().fromString()).positive().max(1000);

// 4. 不相交域异构 Codec 联合
const FlexibleTime = Codec.union(isoDateTime(), int());
```

## 领域工厂与 Class 实例

`withFactory` 在整棵对象树完成校验与转换后调用工厂函数，可返回带方法的对象或真实 `class` 实例（编译期与运行期拒绝函数、数组或非对象返回值）：

```ts
class UserEntity {
  declare readonly id: string;
  readonly #name: string;
  declare readonly role: "admin" | "manager" | "member";
  declare readonly createdAt: Date;
  declare readonly department: UserData["department"];

  constructor({ name, ...fields }: UserData) {
    this.#name = name;
    Object.assign(this, fields);
  }

  get name(): string {
    return this.#name;
  }

  get displayName(): string {
    return `${this.name} · ${this.department.name}`;
  }

  canManage(): boolean {
    return this.role === "admin" || this.role === "manager";
  }
}

const UserEntityModel = User.withFactory((data) => new UserEntity(data));
const entity = UserEntityModel.parse(payload);
const entityDTO: UserDTO = UserEntityModel.encode(entity);
```

- `UserEntityModel` 与 `User` 共享相同的 `InferData` 与 `InferDTO`，原模型保持不变。
- 编码时优先读取实例自有属性；缺少自有属性时沿原型链读取最近的同名 getter（止于 `Object.prototype` 之前，getter 内部抛出的异常原样向上传播），非声明字段（如 `displayName`、`canManage`）不会写出到 DTO。

## 批量别名策略、模型派生与多态联合

对接统一采用 `snake_case` 或 `kebab-case` 的外部协议时，可通过 `Alias` 自动映射字段外部键（单字段显式 `.alias(...)` 优先）；通过 `pick`、`omit`、`partial`、`extend`、`strict` 可从已有模型派生新契约，通过 `Model.union` 组合多态模型：

```ts
import { Alias, arrayOf, literal, Model, string } from "modvia";

// 1. 批量 snake_case 外部键映射（编译期 InferDTO 与运行期同步推导）
const Account = Model.define({
  alias: Alias.snakeCase,
  fields: {
    userId: string(),
    displayName: string().trim().nonEmpty(),
    role: literal("admin", "member").default("member"),
    legacyCode: string().alias("USR_CODE"), // 显式 .alias 优先于模型级 alias
  },
});

// 2. 裁剪、局部可选化与扩展（extend 新增字段自动继承原模型的 Alias.snakeCase 策略）
const AccountSummary = Account.pick("userId", "displayName");
const PatchAccountInput = Account.partial("displayName", "role").strict();
const AdminAccount = Account.extend({
  rolePermissions: arrayOf(string()), // 自动映射为外部键 "role_permissions"
});

// 3. 跨字段对称校验（解码报错路径沿嵌套模型、容器与联合递归翻译为外部键名，编码保持内部键名）
const PasswordPair = Model.define({
  alias: Alias.snakeCase,
  fields: { newPassword: string(), confirmPassword: string() },
}).check((data, ctx) => {
  if (data.newPassword !== data.confirmPassword) {
    ctx.issue({ code: "password.mismatch", message: "Mismatch", path: ["confirmPassword"] });
  }
});

// 4. 按标签字段 O(1) 双向分发的多态模型
const TextBlock = Model.define({
  fields: { kind: literal("text"), body: string() },
});
const ImageBlock = Model.define({
  fields: { kind: literal("image"), imageUrl: string().alias("image_url") },
});

const ContentBlock = Model.union("kind", [TextBlock, ImageBlock]);
```

## 自定义 Codec 与自有链式方法

当业务值与外部表示类型不同时，使用 `Codec.define`（可从 `"modvia"` 或纯内核子路径 `"modvia/codec"` 导入）声明双向转换逻辑；通过传入初始状态 `state` 与状态补丁表 `methods`，自定义编解码器即可获得不可变链式自有方法、`ctx.state` 只读访问、跨 `pipe` 方法透传以及动态 Schema 反射：

```ts
import { Codec } from "modvia/codec";
import { Model } from "modvia";

interface YuanState {
  readonly minCents?: number;
}

const yuanToCents = Codec.define({
  state: {} as YuanState,
  decode(input, ctx) {
    if (typeof input !== "string" || !/^-?\d+(?:\.\d{1,2})?$/.test(input)) {
      return ctx.issue({ code: "money.format", message: "Expected decimal yuan string" });
    }
    const rawCents = Math.round(Number(input) * 100);
    const cents = rawCents === 0 ? 0 : rawCents;
    if (!Number.isSafeInteger(cents)) {
      return ctx.issue({ code: "money.cents", message: "Amount exceeds safe integer cents" });
    }
    if (ctx.state.minCents !== undefined && cents < ctx.state.minCents) {
      return ctx.issue({
        code: "money.min",
        message: `Expected >= ${ctx.state.minCents} cents`,
        params: { minCents: ctx.state.minCents },
      });
    }
    return cents;
  },
  encode(cents, ctx) {
    if (typeof cents !== "number" || !Number.isSafeInteger(cents)) {
      return ctx.issue({ code: "money.cents", message: "Expected integer cents" });
    }
    if (ctx.state.minCents !== undefined && cents < ctx.state.minCents) {
      return ctx.issue({
        code: "money.min",
        message: `Expected >= ${ctx.state.minCents} cents`,
        params: { minCents: ctx.state.minCents },
      });
    }
    return (cents / 100).toFixed(2);
  },
  descriptor: (state) => ({
    kind: "custom",
    format: "yuan-decimal",
    encodedSchema: { type: "string" },
    decodedSchema: {
      type: "integer",
      ...(state.minCents !== undefined ? { minimum: state.minCents } : {}),
    },
  }),
  methods: {
    minCents: (minCents: number) => ({ minCents }),
    nonNegative: () => ({ minCents: 0 }),
  },
});

const Order = Model.define({
  fields: {
    amountCents: yuanToCents.nonNegative().alias("amount_yuan"),
  },
});
```

- 无需状态或自有方法时，可直接调用无状态形式 `Codec.define<T, Encoded>({ decode, encode, descriptor? })`；在 `decode` / `encode` 内可通过 `ctx.issue({ code, message, path?, params? })` 无抛错记录问题并返回 `Failed`（深层辅助函数中需提前中断时使用 `ctx.fail(...)`），亦可通过按方向分型的 `ctx.run(child, input, at?)` 组合子 `Codec`（经 `ctx.failed(v)` 收窄后直接返回 `Failed`）。
- 状态化形式要求初始 `state` 为普通对象，也可可选提供 `validate(nextState)` 在每次派生时执行不变式校验；`methods` 中的方法可返回增量补丁对象或 `(prev) => Partial<State>` 函数，且禁止覆盖 `Codec` 与 `Object.prototype` 保留成员名。
- 生态适配包可通过 `Codec.extendStandard(codec, ext)` 在保留原方法面的前提下扩展 `~standard`。

## 日期时间

`isoDateTime()` 将带时区偏移的 ISO 日期时间字符串与毫秒精度 `Date` 互转：

```ts
import { isoDateTime } from "modvia";

const timestamp = isoDateTime();
const instant = timestamp.decode("2026-11-19T00:15:00.123456+08:00");
timestamp.encode(instant); // "2026-11-18T16:15:00.123Z"
```

- 输入必须包含日期、`T`、完整时分秒以及偏移量（`Z` 或 `-23:59` 至 `+23:59`）；年份支持四位数字或带符号六位数字（`-000000` 非法）。
- 解码截断毫秒之后的小数位，校验公历日期合法性，并检查换算为 UTC 后的时间戳是否落在原生 `Date` 的 `±8_640_000_000_000_000` 毫秒范围内。
- 编码统一输出三位小数秒的 UTC 字符串（`0000`–`9999` 年为四位年份，范围外为带符号六位年份）。

## 递归模型

自引用结构通过 `Codec.lazy(() => Model)` 延迟求值，并为外层变量声明显式类型以帮助 TypeScript 收敛递归推导：

```ts
import { arrayOf, Codec, Model, string } from "modvia";

interface NodeData {
  readonly id: string;
  readonly children: NodeData[];
}
interface NodeDTO {
  id: string;
  children: NodeDTO[];
}

const NodeModel: Model<NodeData, NodeDTO> = Model.define({
  fields: {
    id: string(),
    children: arrayOf(Codec.lazy(() => NodeModel)),
  },
});
```

## 错误码速查

`issue.code`（类型 `IssueCode`，内置子集 `BuiltinIssueCode`）遵循 `<domain>.<reason>` 三层互斥规则：类型层 `type.<kind>`、文本格式层 `format.<wire_format>`、值约束层 `<kind>.<rule>`。带参数约束的问题同时通过冻结的 `issue.params` 透出最小结构化参数，供上层映射多语言文案：

| 错误码                  | `issue.params`                | 触发条件                                                                               |
| ----------------------- | ----------------------------- | -------------------------------------------------------------------------------------- |
| `type.string`           | —                             | `string()`、`.fromString()` 解码、`isoDateTime()` 解码或字符串格式规则收到非字符串输入 |
| `type.number`           | —                             | `number()` 或 `number().fromString()` 编码收到非有限数字                               |
| `type.integer`          | —                             | `int()` 或 `int().fromString()` 编码收到非安全整数                                     |
| `type.bigint`           | —                             | `bigint()` 或 `bigint().fromString()` 编码收到非 `bigint` 值                           |
| `type.boolean`          | —                             | `boolean()` 或 `boolean().fromString()` 编码收到非布尔值                               |
| `type.date`             | —                             | `isoDateTime()` 编码输入不是有效 `Date`                                                |
| `type.array`            | —                             | `arrayOf` 或 `tupleOf` 收到非数组输入                                                  |
| `type.object`           | —                             | 解码输入不是普通对象，或编码输入为 `null`、数组或非对象                                |
| `format.integer_string` | —                             | `int().fromString()` 收到非十进制安全整数文本                                          |
| `format.number_string`  | —                             | `number().fromString()` 收到非有限数值文本                                             |
| `format.bigint_string`  | —                             | `bigint().fromString()` 收到非十进制整数文本                                           |
| `format.boolean_string` | `{ truthy, falsy }`           | `boolean().fromString()` 收到不在真/假词集合内的文本                                   |
| `format.iso_datetime`   | —                             | `isoDateTime()` 收到语法、日历日期、时分秒或时区偏移非法的文本                         |
| `format.iso_date`       | —                             | `isoDate()` 收到非法 `YYYY-MM-DD` 公历日期                                             |
| `format.iso_time`       | —                             | `isoTime()` 收到非法 `HH:mm:ss` 时钟时间                                               |
| `format.uuid`           | —                             | `uuid()` 收到非法 UUID 字符串                                                          |
| `format.email`          | —                             | `email()` 收到非法电子邮箱地址                                                         |
| `format.url`            | —                             | `url()` 收到非法 URL 字符串                                                            |
| `format.ipv4`           | —                             | `ipv4()` 收到非法 IPv4 地址                                                            |
| `format.ipv6`           | —                             | `ipv6()` 收到非法 IPv6 地址                                                            |
| `format.json`           | —                             | `jsonString()` 解码收到非法 JSON 文本                                                  |
| `string.min_length`     | `{ minLength }`               | `string().minLength()` / `.nonEmpty()` / `.length()` 长度不足                          |
| `string.max_length`     | `{ maxLength }`               | `string().maxLength()` / `.length()` 长度超出上限                                      |
| `string.pattern`        | `{ pattern }`                 | `string().pattern()` 未匹配指定正则表达式（`pattern` 为正则源码字符串）                |
| `number.min`            | `{ min }`                     | `number()` 小于闭区间下界（`.min()` / `.nonNegative()`）                               |
| `number.max`            | `{ max }`                     | `number()` 大于闭区间上界（`.max()` / `.nonPositive()`）                               |
| `number.gt`             | `{ gt }`                      | `number()` 未满足严格下界（`.gt()` / `.positive()`）                                   |
| `number.lt`             | `{ lt }`                      | `number()` 未满足严格上界（`.lt()` / `.negative()`）                                   |
| `integer.min`           | `{ min }`                     | `int()` 小于闭区间下界（`.min()` / `.nonNegative()`）                                  |
| `integer.max`           | `{ max }`                     | `int()` 大于闭区间上界（`.max()` / `.nonPositive()`）                                  |
| `integer.gt`            | `{ gt }`                      | `int()` 未满足严格下界（`.gt()` / `.positive()`）                                      |
| `integer.lt`            | `{ lt }`                      | `int()` 未满足严格上界（`.lt()` / `.negative()`）                                      |
| `bigint.min`            | `{ min }`                     | `bigint()` 小于闭区间下界（`.min()` / `.nonNegative()`）                               |
| `bigint.max`            | `{ max }`                     | `bigint()` 大于闭区间上界（`.max()` / `.nonPositive()`）                               |
| `bigint.gt`             | `{ gt }`                      | `bigint()` 未满足严格下界（`.gt()` / `.positive()`）                                   |
| `bigint.lt`             | `{ lt }`                      | `bigint()` 未满足严格上界（`.lt()` / `.negative()`）                                   |
| `date.out_of_range`     | —                             | 日期时间换算为 UTC 后超出原生 `Date` 可表示范围                                        |
| `array.min_length`      | `{ minLength }`               | `arrayOf(codec).minLength()` / `.nonEmpty()` / `.length()` 元素个数不足                |
| `array.max_length`      | `{ maxLength }`               | `arrayOf(codec).maxLength()` / `.length()` 元素个数超出上限                            |
| `tuple.length`          | `{ expected, actual }`        | `tupleOf` 收到的数组长度与声明的元组长度不一致                                         |
| `record.duplicate_key`  | `{ key }`                     | `recordOf` 的键经 `keyCodec` 转换后发生同名碰撞                                        |
| `object.missing_key`    | `{ key }`                     | 解码对象缺少必填外部键，或编码对象缺少可读取的必填声明字段                             |
| `object.unknown_key`    | `{ key }`                     | `Model.strict()` 解码时遇到未声明的外部自有属性                                        |
| `literal.no_match`      | `{ expected }`                | `literal()` 收到声明字面量集合之外的值                                                 |
| `union.no_match`        | —                             | `Codec.union` 的所有候选分支均未匹配当前输入                                           |
| `union.unknown_tag`     | `{ discriminator, expected }` | `Model.union` 的判别字段值不在已注册的分支标签集合内                                   |
| `url.protocol`          | `{ protocol, allowed }`       | `url().protocols()` / `.https()` 协议不在允许白名单内                                  |
| `json.unserializable`   | —                             | `jsonString()` 编码收到不可 JSON 序列化的值                                            |

## 开发与验证

在工作区根目录执行完整构建、检查与测试：

```sh
vp run ready
```
