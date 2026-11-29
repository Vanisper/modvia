# Modvia

Modvia 是面向 TypeScript 应用的双向编解码与领域模型层基础库，核心保持零运行时依赖。

它以双向契约为中心，统一外部数据校验、DTO 键名映射、嵌套对象构造与反向序列化，使业务模块直接消费可信模型，无需重复编写入参检查与字段搬运代码。

## 核心特性

- **职责清晰的三入口分层**：
  - `modvia` 提供一站式领域建模与值编解码能力（`Model`、`Alias`、`Field`、`Codec`、`ValidationError` 以及全部原始标量与值容器）；
  - `modvia/codec` 提供零具体原语体积开销的纯粹编解码内核与扩展 SDK（仅导出 `Codec`、`Field`、`ValidationError` 及扩展类型，供生态适配包与自定义原语作者消费）；
  - `modvia/formats` 按需提供可独立 Tree-shaking 的领域格式与 JSON 文本原语。
- **三段式双向收敛与对称守卫**：严格区分跨表示可逆变形（Morph）、同类型幂等规范化（Normalize）与域内对称精化（Refine / Check），全库统一 `-0 → 0` 规范化与单调区间交集收紧，确保合法值严格满足往返收敛律。
- **普通对象优先，class 可选**：默认产出零额外开销的普通业务数据对象（可选 `.strict()` 拦截未知属性）；通过 `withFactory` 可按需构造真实 `class` 实例并自动支持原型链公开 getter 反向投影。
- **2×2 执行矩阵与全栈互操作**：同时提供面向 `unknown` 动态边界的协变门面 `parse` / `dump` 与编译期锁死双端不变性的强契约原语 `decode` / `encode`（均含零异常栈 `safe*` 变体），原生实现 `StandardSchemaV1`，并通过独立包 `@modvia/json-schema` 与 `@modvia/zod` 支持双视角 JSON Schema / OpenAPI 导出及 Zod v4 桥接。

## 快速示例

```ts
import { Alias, isoDateTime, Model, string, type InferData, type InferDTO } from "modvia";

const User = Model.define({
  alias: Alias.snakeCase,
  fields: {
    id: string(),
    name: string().trim().nonEmpty(),
    createdAt: isoDateTime(),
  },
});

type UserData = InferData<typeof User>;
type UserDTO = InferDTO<typeof User>;

const user = User.parse({
  id: "u-1",
  name: "  林舟  ",
  created_at: "2026-11-09T02:00:00+02:00",
  extra: "ignored",
});
// { id: "u-1", name: "林舟", createdAt: Date("2026-11-09T00:00:00.000Z") }

const dto = User.encode(user);
// { id: "u-1", name: "林舟", created_at: "2026-11-09T00:00:00.000Z" }
```

## 文档导航

- [核心包使用手册](packages/modvia/README.md)：`modvia`、`modvia/codec` 与 `modvia/formats` API 用法、场景示例与稳定错误码表。
- [JSON Schema 导出手册](packages/json-schema/README.md)：`@modvia/json-schema` 双视角 Schema 导出与 `StandardJSONSchemaV1` 集成。
- [Zod 桥接手册](packages/zod/README.md)：`@modvia/zod` 双向桥接用法与可逆性守卫。
- [架构与包规划](docs/architecture.md)：分层模型、模块边界与演进路线。
- [语义与设计规范](docs/design.md)：三段式收敛律、组合代数与对象读写不变量。
- [变更日志](CHANGELOG.md)：各版本发布说明与变更记录。

## 工作区开发

```sh
vp install --frozen-lockfile
vp run ready
vp run bench
```

`vp run ready` 按依赖顺序执行：

1. 工作区构建（生成 `dist` 与类型声明，并通过 `publint` 与 `attw` 校验包出口契约）；
2. 格式、静态类型检查（含 `exactOptionalPropertyTypes`）与分层依赖守卫；
3. 单元、静态类型健全性、属性与产物集成测试（三段式往返收敛律与 `ip` / `temporal` 预言机对照以 `fast-check` 属性测试锁定；`tests/artifact.test.ts` 直接通过包出口与外部 `tsc --declaration` 验证构建产物可移植性）。

`vp run bench` 先构建各包产物，再通过隔离的 `vp test bench --run` 消费外部化 `dist` 产物执行核心热路径基准（`packages/modvia/benchmarks`）与跨库对比基准（`packages/zod/benchmarks`）。

核心实现位于 `packages/modvia`，生态导出与桥接位于 `packages/json-schema` 与 `packages/zod`。
