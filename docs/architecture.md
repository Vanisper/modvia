# Modvia 架构与包规划

Modvia 以双向编解码契约为底座，围绕应用数据边界组织校验、结构映射与领域建模。本文定义项目的分层边界、包拓扑、模块归纳准则与文档分工。

## 分层模型

核心能力自底向上按单向无环依赖划分为六层，下层不感知上层概念：

1. **基础运行时工具层（Shared Utilities，`src/shared`）**
   - 承载零领域概念的 JavaScript 语言机制封装（如跨上下文纯对象判定、递归深冻结克隆、安全自有属性定义、有限标量字面量判定与 `-0 → 0` 归一去重）。
   - 按细粒度主题拆分模块，不设聚合入口，不感知任何标量规则、编解码或模型概念。
2. **纯标量计算原子层（Pure Computational Scalars，`src/scalars`）**
   - 承载零 `Codec` 耦合的纯数学、词法与时间计算原语：离散长度闭区间交集代数、通用全序开闭区间交集代数（连续浮点数、离散安全整数与大整数）、跨上下文无状态正则提取、布尔候选词表编译、公历闰年与 ISO 日期时间换算以及 RFC 4291 IPv4/IPv6 纯词法扫描器。
   - 不构造 `Codec` 实例、不分配校验错误对象，供上层容器算子、原始标量编解码器与领域格式规则跨层共享。
3. **双向编解码引擎与算子层（Codec Kernel & Operators，`src/codec`）**
   - **内核协议与命名空间（`core`）**：定义协变标准协议 `StandardCodec<out T, out E>`、双端不变标准实例 `Codec<T, E>`、带多层上游栈的特征承载体 `WithCodecTrait<T, E, Trait, Root>`、协变属性协议 `StandardField` 与属性描述符 `Field`，并同源承载核心组合算子（`pipe`、`lazy`、`union`）与原地合并命名空间。
   - **执行调度底座（`core`）**：基于成对执行内核（`{ decode, encode, canonicalize? }`）、浅层原型类、逐次独占 `IssueCollector`、冻结原型无闭包上下文、集中错误码目录与 `StandardSchemaV1` 挂载机制运行。
   - **容器算子（`operators`）**：基于 `context.run` 构建数组、异构元组与动态字典容器（`arrayOf` 复用 `src/scalars` 的长度区间交集代数，`recordOf` 防御性隔离原型属性碰撞）。
4. **原始标量与领域格式编解码层（Primitives & Domain Formats，`src/primitives` / `src/formats`）**
   - **原始标量层（`src/primitives`）**：将 `src/scalars` 的计算原子桥接至 `src/codec`，提供 `string`、`number`、`int`、`bigint`、`boolean`、`literal`、`unknown` 与 `isoDateTime`，并在有序数值与布尔原语上统一内建 `.fromString()` 外部字符串介质切换。
   - **领域格式层（`src/formats`）**：按主题子目录组织互联网、标识、日历时间与 JSON 文本格式（`uuid`、`email`、`url`、`ipv4`、`ipv6`、`isoDate`、`isoTime`、`jsonString`、`jsonOf`）；`primitives` 与 `formats` 平级隔离、互不依赖。
5. **领域模型内核（Model Core，`src/model/core`）**
   - 组合字段表形成对象级双向契约，负责外部键唯一性检查、字段内省、结构与别名继承派生（`pick` / `omit` / `partial` / `extend` / `strict`）、文档说明（`describe`）、工厂实例化（`withFactory`）以及原型链公开 getter 反向投影。
6. **领域模型算子（Model Operators，`src/model/operators`）**
   - 基于模型内核构建多模型高阶组合能力（按共有字面量标签 $O(1)$ 分发的多态联合 `Model.union`）。

## 包拓扑与跨包复用策略

工作区采用「单核心包多子路径 + 独立生态适配包」的拓扑结构，三个核心子路径职责边界严格互斥或包含，杜绝重复导出歧义与下游 `.d.ts` 不可移植命名（`TS2883`）：

- **`modvia`（位于 `packages/modvia`）**：唯一零依赖核心包，对外提供三个职责分明的模块入口：
  - `modvia`（对应 `src/index.ts`）：面向业务应用的一站式主入口，导出 `Model`、`Alias`、`Field`、`Codec`、`ValidationError`、全部 0 阶原始标量（`string`、`number`、`int`、`bigint`、`boolean`、`literal`、`unknown`、`isoDateTime`）、1 阶值容器（`arrayOf`、`tupleOf`、`recordOf`）及精简的公共类型工具。
  - `modvia/codec`（对应 `src/codec.ts`）：纯粹的编解码内核与自定义扩展 SDK 入口，仅导出 `Codec`、`Field`、`ValidationError` 以及编写状态化自定义原语或生态适配包所需的扩展类型，不包含任何具体标量或容器构造器。
  - `modvia/formats`（对应 `src/formats.ts`）：导出按需 Tree-shaking 的无依赖领域格式与 JSON 桥接原语（`uuid`、`email`、`url`、`ipv4`、`ipv6`、`isoDate`、`isoTime`、`jsonString`、`jsonOf` 及 `JsonValue` / `JsonCompatible`），不进入主入口包体积。
- **生态适配与元 Schema 导出包**：
  - 凡涉及第三方校验库、元 Schema 导出或框架特定集成的能力，均在独立包中通过 `peerDependencies` 承接，不进入 `packages/modvia`。
  - `@modvia/json-schema`（位于 `packages/json-schema`）：仅依赖 `modvia/codec`（`Codec.inspect`、`Field.is`、`Codec.extendStandard`），按 DTO / Data 双视角导出 Draft-2020-12、Draft-07 与诚实边界下的 OpenAPI 3.0 Schema，并提供 `StandardJSONSchemaV1` 协议包装 `withJsonSchema`。
  - `@modvia/zod`（位于 `packages/zod`）：仅依赖 `modvia/codec` 与公开的 `zod/v4/core` API，将对称 Zod Schema 与双向 `z.codec` 桥接为标准 `Codec`，同步提取 `globalRegistry` 说明与双端 JSON Schema 元数据。
- **多包共享工具演进策略**：
  - 单产品包阶段，无领域工具与纯标量计算原子分别置于 `packages/modvia/src/shared/` 与 `src/scalars/`，由静态规则锁定单向边界。
  - 当引入第二个领域包需要跨包复用底层计算工具时，可按需上提为工作区私有源码包并在 `vp pack` 构建期内联打包，确保发布的 npm 包始终保持零运行时依赖。

## 源码与测试目录结构

`packages/modvia/src` 按单向依赖层级组织目录，全部子目录内部均不设中间二次转出文件，统一由顶层三个包入口（`index.ts`、`codec.ts`、`formats.ts`）汇总公开模块：

```text
packages/modvia/src/
├── index.ts                      # 主入口（"modvia"）：一站式导出模型、核心主体、标量与容器
├── codec.ts                      # 子入口（"modvia/codec"）：纯粹 Codec 内核与扩展 SDK 入口
├── formats.ts                    # 子入口（"modvia/formats"）：按需领域格式与 JSON 桥接入口
├── shared/                       # 零领域基础工具层（不感知任何上层概念）
│   ├── object.ts                 # [内部] 跨上下文纯对象判定、递归深冻结克隆与安全自有属性写入
│   └── value.ts                  # [内部] 有限标量字面量判定、-0 → 0 归一去重与文本格式化
├── scalars/                      # 零 Codec 耦合纯标量计算原子层（仅允许依赖 shared）
│   ├── string.ts                 # [内部] 跨上下文无状态正则校验与克隆（保留 flags）
│   ├── boolean.ts                # [内部] 布尔真假候选词表编译、查表与规范化写出
│   ├── temporal.ts               # [内部] 公历闰年、ISO 日期/时钟校验与 UTC 时间戳换算
│   ├── ip.ts                     # [内部] IPv4 八位组与 RFC 4291 IPv6 纯词法扫描器
│   ├── bounds/
│   │   ├── length.ts             # [内部] 离散非负长度区间交集代数（供 string 与 arrayOf 共享）
│   │   └── ordered.ts            # [内部] 全序开闭区间单调交集与判空代数（浮点 / 整数 / bigint）
│   └── numeric/
│       ├── number.ts             # [内部] 有限浮点数守卫（-0 → 0）、十进制/科学计数法文本双向解析
│       ├── int.ts                # [内部] 安全整数守卫（-0 → 0）与十进制文本双向解析
│       └── bigint.ts             # [内部] 原生 bigint 守卫与严格十进制文本双向解析
├── codec/                        # 纯粹双向编解码引擎与算子层（严禁导入 primitives / formats / model）
│   ├── core/                     # 编解码内核与命名空间（严禁导入 operators）
│   │   ├── types.ts              # [公开] StandardCodec / StandardField / Branded / CodecDescriptor / IssueCode / StandardSchemaV1
│   │   ├── issues.ts             # [内部] 全库内置错误码目录、默认消息与 params 构造器（导出 BuiltinIssueCode）
│   │   ├── guards.ts             # [内部] 定义期参数守卫（含 assertValueCodec，统一 TypeError / RangeError 规则）
│   │   ├── errors.ts             # [公开] ValidationError（含跨上下文 ValidationError.is）
│   │   ├── collector.ts          # [内部] 逐次独占 IssueCollector、递归深冻结 params 与私有 INVALID 哨兵
│   │   ├── internals.ts          # [内部] 模块私有 WeakMap 注册表（Kernel / Descriptor）
│   │   ├── context.ts            # [内部] 回调期作用域 context（fail / issue / run / failed）与异常收敛
│   │   ├── kernel.ts             # [内部] 成对执行内核代数（一步编码规范化、pipe / refine / check / literal / lazy / union）
│   │   ├── descriptor.ts         # [内部] Codec.inspect 与描述符推导（refined 归并、静态字面量与递归多段路径翻译）
│   │   ├── field.ts              # [内部] FieldImpl 槽位描述符与 StandardField 品牌识别
│   │   ├── codec.ts              # [内部] CodecImpl 基类与 Codec.extendStandard
│   │   ├── trait.ts              # [内部] TraitCodec 上游槽、说明重绑与 createFamily 族原型构造器
│   │   ├── define.ts             # [内部定义] Codec.define（无状态直构 CodecImpl，状态化直构 TraitCodec 族）
│   │   ├── combinators.ts        # [内部定义] 双端中间类型锁死的 pipe、lazy、unionOf
│   │   └── namespace.ts          # [公开] Codec 与 Field 原地 interface + const 合并命名空间及 WithCodecTrait
│   └── operators/                # 值容器算子
│       └── containers.ts         # [公开] arrayOf、recordOf、tupleOf
├── primitives/                   # 原始标量编解码器层（消费 scalars + codec，严禁导入 formats / model）
│   ├── string.ts                 # [公开] string（StringCodec）
│   ├── boolean.ts                # [公开] boolean（含 .fromString() → BooleanStringCodec）
│   ├── literal.ts                # [公开] literal（有限标量字面量）
│   ├── unknown.ts                # [公开] unknown
│   ├── datetime.ts               # [公开] isoDateTime（复用 scalars/temporal）
│   └── numeric/
│       ├── shared.ts             # [内部] 有序数值通用工厂与单调区间交集归并
│       ├── number.ts             # [公开] number（含 .fromString() 字符串介质切换）
│       ├── int.ts                # [公开] int（含 .fromString() 字符串介质切换）
│       └── bigint.ts             # [公开] bigint（含 .fromString() 字符串介质切换）
├── formats/                      # 按需领域格式子模块（消费 scalars + codec，严禁导入 primitives / model）
│   ├── email.ts                  # [公开] email（EmailCodec）
│   ├── uuid.ts                   # [公开] uuid
│   ├── net/
│   │   ├── url.ts                # [公开] url（UrlCodec，RFC 3986 / WHATWG 严格双向守卫）
│   │   ├── ipv4.ts               # [公开] ipv4（复用 scalars/ip）
│   │   └── ipv6.ts               # [公开] ipv6（复用 scalars/ip）
│   ├── temporal/
│   │   ├── iso-date.ts           # [公开] isoDate（复用 scalars/temporal 公历校验）
│   │   └── iso-time.ts           # [公开] isoTime（复用 scalars/temporal 时钟校验）
│   └── json/
│       ├── json-string.ts        # [公开] jsonString（Codec<JsonValue, string>，双端 -0 → 0 归一）
│       └── json-of.ts            # [公开] jsonOf（JsonCompatible 约束 + 保留下游 WithCodecTrait 方法）
└── model/                        # 领域模型模块（单向依赖 codec + shared，严禁导入 scalars / primitives / formats）
    ├── namespace.ts              # [公开] Model 原地 interface + const 合并命名空间（Model.define、Model.union）
    ├── core/                     # 模型内核（严禁导入 model/operators 与 model/namespace）
    │   ├── types.ts              # [内部] 字段表静态布局（DataShape / DTOShape）与工厂返回约束
    │   ├── alias.ts              # [公开] Alias 原地 interface + const 合并命名空间与尾递归词法映射类型
    │   ├── define.ts             # [内部定义] defineModelImpl、结构/严格/别名继承派生与默认回退核验
    │   └── fields.ts             # [内部] 字段解析、外部键去重与原型链 getter 异常透传读取
    └── operators/                # 多模型高阶组合算子
        └── tagged-union.ts       # [内部定义] 按共有判别字段分发的 taggedUnion（由 Model.union 暴露）
```

测试目录 `packages/modvia/tests/` 按源码分层同构组织（`shared/`、`scalars/`、`codec/`、`primitives/`、`formats/`、`model/`），并配备三段式收敛律属性测试（`laws/roundtrip.test.ts`）、静态类型健全性与型变反例测试（`types/soundness.test.ts`）以及顶层产物与 `.d.ts` 声明发射测试（`artifact.test.ts`）。

根级 `vite.config.ts` 通过 `no-restricted-imports` 静态守卫看守全部内部层级、平级子域、相对路径形态与包入口自引用边界。

## 文档体系分工

仓库文档按受众与抽象层级分离职责，避免多处重复维护同一细节：

- [README.md](../README.md)：仓库概览、核心特性、最小示例与工作区命令导航。
- [AGENTS.md](../AGENTS.md)：面向协作者与自动化代理的工程红线、分层约束与工具链操作事实。
- `docs/architecture.md`（本文）：整体分层架构、包边界、目录归纳与演进路线。
- [docs/design.md](./design.md)：正向语义规范，阐明三段式收敛律、组合代数、作用域边界与对象读写不变量。
- [packages/modvia/README.md](../packages/modvia/README.md)：面向使用者的 `modvia`、`modvia/codec` 与 `modvia/formats` API 参考、场景示例与错误码速查表。
- [packages/json-schema/README.md](../packages/json-schema/README.md)：`@modvia/json-schema` 双视角 Schema 导出与 `StandardJSONSchemaV1` 对接说明。
- [packages/zod/README.md](../packages/zod/README.md)：`@modvia/zod` 双向桥接用法与可逆性守卫说明。

## 扩展准则

后续能力演进严格遵循以下架构边界：

- **新增标量计算与领域格式**：零 `Codec` 耦合的纯数学或词法判定下沉至 `src/scalars/`；通用协议级格式规则作为独立文件或主题子目录放入 `src/formats/` 并由 `src/formats.ts` 按需导出，保持主入口包体积恒定。
- **新增外部生态桥接与元协议导出**：面向其他校验库（如 Valibot、ArkType）或规范导出的集成能力一律在 `packages/*` 下建立独立包并通过 `peerDependencies` 承接，依托公开的 `modvia/codec`（`Codec.inspect` 与 `Codec.define`）双向契约完成对接，不向 `packages/modvia` 引入外部依赖。
- **跨包底层工具共享**：当多领域包需要共享 `src/shared/` 或 `src/scalars/` 原子时，上提为工作区私有源码包（`"private": true`）并在 `vp pack` 构建期内联，确保发布的全部核心产物维持零运行时依赖。
