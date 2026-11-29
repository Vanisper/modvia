# Modvia 语义与设计规范

Modvia 工作在 TypeScript 应用的数据边界：接入层将不可信的外部输入解码为规范业务值，写出层按同一份声明将业务值验证并编码回规范外部表示。本文定义核心抽象的代数契约与执行不变量。

## 三段式受限收敛律与操作三分原则

### 操作三分原则

所有编解码操作严格划分为三类互不越界的原语：

- **跨表示变形（Morph，`E ↔ T`）**：改变值的外部与内部表示（如 `string ↔ Date`、`string ↔ number`、`DTO ↔ 领域实体`），必须显式声明正向 `decode` 与反向 `encode`（如 `Codec.define`、`Codec.pipe`），禁止引入破坏编码可逆性的单向转换或隐式宽泛强转。
- **同类型规范化（Normalize，`T → T`）**：不改变类型，仅将合法值投影至幂等规范形态（如 `.normalize(s => s.toLowerCase())`、空白裁剪、小写 UUID、UTC 时间字符串）；解码与编码两端共同保证输出落在同一规范子集内。
- **域内精化与品牌（Refine / Check / Brand，`T ⊇ SubT`）**：不改写值，仅对已完成规范化的业务值收窄合法子集（`.refine` 支持类型守卫收窄与结构化 `params`，`.check` 支持过程式多问题收集）或附加零运行时开销的编译期名义标签（`.brand<Name>()`）；守卫在解码与编码两端对称执行，防止非法状态流入领域层或流出至外部协议。
- **双端类型诚实性准则**：`Codec<T, Encoded>` 的外部泛型 `Encoded` 必须精确对应合法外部表示的最小静态类型；仅当外部槽位本身允许任意动态形态（如 `unknown()` 及其品牌/精化派生）时 `Encoded` 才为 `unknown`。

### 三段式受限收敛律

由于同类型规范化（如 `trim`、`lowercase`）与多对一外部表示（如带任意时区偏移的 ISO 时间、大小写不敏感布尔文本）天然将宽泛合法输入投影到唯一规范代表元，Modvia 精确遵循以下三段式代数定律：

1. **闭合律（Closure Law）**：对任意业务候选输入 `t`，只要 `encode(t)` 成功产出外部表示 `e`，则 `decode(e)` 必然成功，绝不写出自身无法重新解码的外部载荷。
2. **规范不动点律（Canonical Fixed-Point Law）**：在规范业务值子集 $T_{\text{canon}} = \text{Image}(\text{decode})$（含模型 `.default()` 经内核规范化后的产出）上，当 `.or` 或 `Codec.union` 各候选分支的外部编码值域互不相交时，严格满足 `decode(encode(t)) ≡_T t`（等价于对任意合法外部输入 `e` 恒有 `decode(encode(decode(e))) ≡_T decode(e)`）。
3. **一步编码规范化律（Single-Step Encode Canonicalization Law）**：对尚未归一但满足契约的手工构造业务值 `t`（如含首尾空白的字符串或大写邮箱），`encode(t)` 先执行同类型规范化，再对规范化结果运行 `refine` / `check` 守卫并写出规范外部表示，一步到位满足 `encode(decode(encode(t))) ≡_E encode(t)`。
4. **全局零值等价归一**：JavaScript 中 `-0 === 0` 但 `Object.is(-0, 0)` 为 `false` 且 `JSON.stringify(-0)` 输出 `"0"`；全库在 `number()`、`int()`、数值区间参数、`.fromString()`、`literal()`、`.or()`、`jsonString()` 与 `@modvia/zod` 双端统一将 `-0` 规范化为 `+0`，彻底消除数值零值往返分叉。

## 核心抽象、型变契约与作用域

系统由四个渐进协议/主体与对应的类型-值原地合并命名空间构成：

| 接口 / 主体                     | 型变性质     | 所属作用域   | 职责与静态操作                                                                                                                                                                  |
| ------------------------------- | ------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `StandardCodec<out T, out E>`   | 双端严格协变 | 协变标准协议 | 仅含面向未知输入的协变门面（`parse` / `dump` / `safe*`）与 `StandardSchemaV1`，供容器参数、`CodecDescriptor` 与生态适配包协变接收任意实例。                                     |
| `Codec<T, E>`                   | 双端严格不变 | 值级主体     | 标准双向编解码器（以函数属性 `decode: (input: E) => T` 与 `encode: (value: T) => E` 锁死双端不变性）；静态提供 `define`、`inspect`、`extendStandard`、`pipe`、`lazy`、`union`。 |
| `Field<T, E, Source, Presence>` | 双端严格不变 | 对象属性级   | 对象属性槽位描述符（继承协变只读协议 `StandardField`，承载槽位级 `source`、`presence`、`description`、`fallback` 与 `codec`）；静态提供 `Field.is`。                            |
| `Model<Data, DTO, Out>`         | 双端严格不变 | 领域模型级   | 组合字段表形成对象级双向契约（继承 `Codec<Out, DTO>`）；静态提供 `Model.define` 与 `Model.union`，批量键映射策略归属 `Alias` 命名空间。                                         |

作用域正交规则如下：

- 有序数值与布尔原始标量（`number`、`int`、`bigint`、`boolean`）默认以原生类型作为外部编码介质，并统一提供根实例专属的 `.fromString()` 切换为严格收敛的字符串外部表示（可与区间方法、`describe` 按任意顺序交换调用；`boolean().fromString()` 进一步提供 `.tokens(truthy, falsy)` 与 `.caseSensitive()`）。
- 任意值级 `Codec`（包括嵌套 `Model`）都可直接调用 `.alias(name)`、`.optional()` 或 `.default(...)` 跃迁为 `Field`。
- 值级容器与组合算子（`arrayOf`、`tupleOf`、`recordOf`、`Codec.pipe`、`Codec.lazy`、`Codec.union`）仅接受标准值级 `StandardCodec`，在编译期与定义期同时拒绝 `Field` 与未注册的伪造对象。
- 若需复用已有 `Field` 的底层值规则作为容器元素，可通过 `field.codec` 显式取回纯值级 `Codec`。

## 执行模型与 2×2 边界协议

消费端执行接口按「方向（正向 / 反向）× 编译期入参状态（已知契约 / 未知 `unknown`）」构成正交的 2×2 矩阵，并共享同一套零异常栈 `IssueCollector` 调度内核：

| 方向            | 强契约原语（编译期锁死两端静态类型）           | 动态边界门面（编译期放宽入参为 `unknown`）        |
| --------------- | ---------------------------------------------- | ------------------------------------------------- |
| 正向（外 → 内） | `decode(input: E): T` / `safeDecode(input: E)` | `parse(input: unknown): T` / `safeParse(unknown)` |
| 反向（内 → 外） | `encode(value: T): E` / `safeEncode(value: T)` | `dump(input: unknown): E` / `safeDump(unknown)`   |

- **`decode` / `encode`**：在编译期校验上下游已知类型契约并提供属性补全，运行时仍执行完整的零信任校验。
- **`parse` / `dump`**：面向编译期未知或动态来源（如原始网络载荷、未定型表单草稿、通用缓存/消息中间件），运行时验明正身并转换。
- **抛错与安全结果对偶**：`safeDecode`、`safeEncode`、`safeParse` 与 `safeDump` 直接返回冻结的判别联合 `SafeResult<T>`，全程不构造 `Error` 实例；普通方法仅在顶层出口一次性构造并抛出 `ValidationError`（可通过 `ValidationError.is(err)` 跨上下文识别）。
- **执行方法可解构，构建方法约束接收者 `this`**：2×2 执行方法在构造期绑定 `this: void`，允许直接解构或作为回调传入（如 `items.map(User.parse)`）；链式构建方法挂在浅层内部类原型上并在编译期与运行期双重校验有效接收者 `this`。
- **自定义规则契约（`Codec.define`）**：在正反两端均接收 `unknown` 输入，可通过 `context.issue({ code, message, path?, params? })` 无抛错记录问题并返回不透明 `Failed` 标记（传入的 `params` 仅允许无环原始值、数组与纯对象，递归深冻结并拒绝循环引用及 `Date` / `Map` / `Set` 等可变对象），通过 `context.fail(code, message, params?)` 从深层辅助函数或 `.check` 立即中断当前规则，或通过按方向分型的 `context.run(child, input, at?)` 在同一收集器与路径下组合子 `Codec`；每次回调使用独立轻量 `context` 实例并在返回后立即关闭生命周期。
- **执行内核与只读结构描述符分离**：运行时校验始终直接执行成对函数闭包；内置原语、容器、组合子、模型与 `modvia/formats` 同步挂载冻结的 `CodecDescriptor`（通过 `Codec.inspect(codec)` 读取），供 `@modvia/json-schema` 导出标准 Schema。
- **Standard Schema 互操作**：所有值级 `Codec` 与 `Model` 原生实现 `StandardSchemaV1`（`"~standard"`），并可通过 `Codec.extendStandard(codec, extension)` 派生挂载扩展协议的同构实例（后续继续调用链式派生方法时返回未挂载扩展的新鲜纯净实例，杜绝陈旧元数据漂移）。

## 组合代数、区间半格与三阶单向跃迁

### 三类信息维度与单调合并律

编解码链式操作按代数性质严格区分为三类：

- **同阶配置半格与覆盖状态（State，完全可交换）**：
  - **区间边界单调求交（Meet-Semilattice）**：有序数值边界（`min` / `max` / `gt` / `lt` / `positive` / `nonNegative` / `negative` / `nonPositive`，包括同端点开闭混用如 `.min(0).gt(0)` 收敛为严格开下界 `> 0`）与离散长度边界（`string` 与 `arrayOf` 的 `minLength` / `maxLength` / `length` / `nonEmpty`）多次调用时按数学区间交集单调收紧，100% 满足交换律且绝不静默放宽已声明约束；交集为空时定义期立即抛出 `RangeError`。
  - **显式集合替换（Last-Write-Wins）**：布尔文本候选词表（`.tokens()`）、URL 允许协议白名单（`.protocols()` / `.https()`）、正则模式（`.pattern()`）、字段外部名（`.alias()`）与模型工厂（`.withFactory()`）按后写替换更新。
- **静态描述元数据（Meta `description`，同阶可交换、跨层守界）**：在 `Codec`、`Field` 与 `Model` 各自层级独立存储且与同阶全部配置方法换序等价；将带自有方法的 `TraitCodec` 作为下游接入 `pipe` 时，下游自身的 `description` 保留在 `pipe.second` 节点而不覆盖外层或上游说明；进入 `Field` 阶后，`field.describe(text)` 仅写入属性槽位说明而不克隆底层 `field.codec`。
- **因果变换管道（Pipeline，顺序即语义）**：通用闭包与结构包裹算子（`.normalize`、`.refine`、`.check`、`.or` / `.nullable`、`.pipe`）构成由内向外的洋葱管道，调用先后直接表达因果顺序（相邻 `.or(a).or(b)` 按有限字面量并集自动扁平合并并保留外层 `description`）。

### 三阶单向跃迁

每次调用修饰方法均返回冻结的新定义，链式调用遵循由内向外的**三阶单向跃迁**：

1. **第一阶：特征派生阶（`WithCodecTrait`）**：承载内置有参原语与状态化 `Codec.define({ state, validate?, decode, encode, descriptor?, methods })` 的配置方法；通过 `.pipe()`、`Codec.pipe()` 或 `jsonOf()` 接入上游时自动保留下游全部值域方法并将外部类型重绑为上游 `Encoded`，而根实例专属的 `.fromString()` 在接入上游后同步收敛消失。
2. **第二阶：通用值级阶（`Codec`）**：调用 `.refine`、`.check`、`.normalize`、`.brand<Name>()`（强制显式非空字面量品牌名，保留 `null | undefined` 分支且对 `unknown` 安全收窄）、`.or` 或 `.nullable` 后，静态类型单向收敛为标准 `Codec<T, Encoded>`。
3. **第三阶：对象槽位阶（`Field`）**：调用 `.alias`、`.optional` 或 `.default` 后跃迁为对象属性槽位描述符；同一槽位上的 `.describe`、`.alias`、`.optional` / `.required` / `.default` 与 `.or` / `.nullable` 完全换序等价。

通用组合算子遵循以下不变量：

- **双端对齐管道（`.pipe` / `Codec.pipe`）**：静态类型严格锁死上游业务类型 `T` 与下游外部类型 `NextEncoded` 双端相等，防止协变拓宽在反向 `encode` 时击穿上游不变量；解码按 `first → second` 执行，编码按 `second → first` 逆序执行。
- **有限标量字面量与不交叠前置条件（`literal` / `.or` / `.nullable`）**：仅接受有限标量字面量（`string | number (有限数, -0→0) | boolean | null`），定义期拒绝 `undefined`、`NaN` 与 `±Infinity`。`.or(...)` 在双端均优先按 `Object.is` 短路匹配字面量哨兵；当基础 `Codec` 含规范化步骤时，声明的哨兵字面量不应落在基础 `Codec` 的非规范输入原像内（如避免对 `string().trim()` 追加含空白哨兵 `"  "`），以满足规范不动点律的不交叠前置条件。
- **不相交域多分支联合（`Codec.union`）**：按参数顺序依次尝试分支，首个无错分支胜出并回滚前序试探记录，全部失败时报 `union.no_match`；对象多态场景应使用按判别键 $O(1)$ 分发的 `Model.union`。

### 缺键与特殊值的正交矩阵

在对象模型边界上，属性未传入与属性值显式为 `undefined`（如 ES2022 `class` 未赋值可选字段、React 表单未填项 `{ bio: undefined }` 及 `exactOptionalPropertyTypes` 下的显式 `undefined`）统一视为「属性缺席」；而 `null` 作为显式 JSON 字面量独立受 `.nullable()` 控制。

以 `SKU = string().trim().nonEmpty()` 为例：

| 字段声明                    | `{}`（缺键） | `{ sku: undefined }` | `{ sku: null }` |
| --------------------------- | ------------ | -------------------- | --------------- |
| `SKU`                       | 报缺键错误   | 报类型错误           | 报类型错误      |
| `SKU.nullable()`            | 报缺键错误   | 报类型错误           | 保留 `null`     |
| `SKU.optional()`            | 省略该键     | 省略该键（双端一致） | 报类型错误      |
| `SKU.optional().nullable()` | 省略该键     | 省略该键（双端一致） | 保留 `null`     |
| `SKU.default("  n/a  ")`    | 填入 `"n/a"` | 填入 `"n/a"`         | 报类型错误      |

- `.default(provider)` 支持不可变原始值（含 `bigint` 与 `unknown`）或工厂函数 `() => T`（对象、数组、`Date` 等可变值在编译期与定义期强制要求传入工厂函数）；回退值在解码期统一流经字段底层 `Codec` 执行规范化与守卫校验，确保默认产出天然属于规范值集 $T_{\text{canon}}$。

## 对象模型读写契约

### 定义期约束与批量别名策略

- 模型仅收集字段表中自有、可枚举的字符串键（数字属性名按语言规范转为字符串，符号键忽略）。
- 可通过 `Model.define({ alias, fields })`（`Alias.snakeCase`、`Alias.kebabCase` 或 `Alias.define`，内置驼峰切分采用累加器尾递归模板类型，支持任意长字段名）自动推导未显式声明 `.alias(...)` 字段的外部键名；单字段显式 `.alias(...)` 始终优先。
- 同一模型内所有字段解析后的外部键名必须唯一，重复时定义期立即抛出 `RangeError`。
- `"__proto__"` 可安全用作内部业务键或外部 DTO 键。

### 解码外部输入与编码业务对象

1. **解码（DTO → Data / Entity）**：输入须为普通对象（原型为 `Object.prototype` 或 `null`）；默认忽略未声明外部属性，经 `.strict()` 派生后对未声明自有属性报 `object.unknown_key`；未挂载 `withFactory` 时返回新建普通对象（`InferData` 在静态类型上标记属性为 `readonly`，运行时不执行隐式 `Object.freeze`），挂载 `withFactory` 时调用工厂并校验返回值为非数组对象（拒绝函数、数组或原始值）。
2. **编码（Data / Entity → DTO）**：输入须为非空、非数组对象；优先读取同名自有属性，缺失时沿原型链向上查找最近的同名属性描述符（止于 `Object.prototype` 之前）：若为可读 `get` 访问器则调用并采用返回值（getter 抛出的运行时异常原样透传，绝不吞没伪装为缺键校验错误），若为普通方法、数据属性或仅 `set` 访问器则遮蔽上层并按缺席处理；可选字段值为 `undefined` 时省略外部键，写出全新普通 DTO 对象。

### 结构派生、递归路径翻译与多态联合

- **字段表结构派生（`pick` / `omit` / `partial` / `extend`）**：自动继承原模型的 `strict` 边界策略与模型级 `alias` 命名策略（`extend` 中新增或覆写且未显式调用 `.alias()` 的字段自动套用原模型的 `alias` 策略），同时重置 `withFactory` 与外层 `description`。
- **递归多段路径自动翻译（`Model.check`）**：对模型调用 `.check(...)` 并通过 `context.issue({ path: [...] })` 报告深层业务路径时，解码阶段沿嵌套 `Model`、`arrayOf`、`tupleOf`、`recordOf` 与 `Model.union` 的结构描述符递归将每层业务字段名翻译为对应的外部 DTO 键名（遇到自定义跨表示 `pipe` 边界时停止透传），编码阶段保持内部业务键名。
- **按标签分发的多态联合（`Model.union`）**：要求各分支均声明同一必填静态字面量判别键且映射至同一外部键名；解码按外部判别键 $O(1)$ 查表分发，编码读取自有属性或原型链 getter 后分发至对应分支。

## 标量介质切换、URL 与 JSON 契约

- **原始标量 `.fromString()`**：`number`、`int`、`bigint` 解码严格拒绝空串、首尾空白、十六进制/八进制前缀与越界文本，`-0` 与 `"-0"` 统一归一为 `0` 与 `"0"`；`boolean().fromString()` 默认大小写不敏感匹配 `"true"` / `"false"` 并编码写出首词。
- **日期时间（`isoDateTime`）**：要求完整日期、`T`、时分秒与显式时区偏移（`Z` 或 `±HH:mm`），校验公历闰年与大小月天数，编码统一通过 `Date.prototype.toISOString` 输出毫秒精度 UTC 字符串。
- **严格 URL（`url`）**：要求不含控制字符、空白、反斜杠及 RFC 3986 未转义非法字符的合法绝对 URL，对 `http:` / `https:` / `ws:` / `wss:` / `ftp:` 强制要求非空双斜杠宿主名，并通过 `.protocols(...)` 或 `.https()` 执行协议白名单守卫；`url()` 对合法原串做原样对称保留，若业务需统一主机名大小写或默认斜杠可显式串联 `.normalize(u => new URL(u).href)`。
- **严格 JSON 树（`jsonString` / `jsonOf`）**：`jsonString()` 类型为 `Codec<JsonValue, string>`，双端递归校验纯 JSON 值树（仅允许普通对象、数组、字符串、布尔、`null` 与有限数值，拒绝自定义类实例、`undefined`、`NaN`、`±Infinity`、`bigint`、循环引用及不可序列化的 `toJSON` 伪装，getter 异常原样重抛，失败精确报告子路径并将 `-0` 归一为 `0`）；`jsonOf(codec)` 在编译期通过 `JsonCompatible` 拦截外部类型不可 JSON 化的规则。
