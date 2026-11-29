# Modvia

面向 TypeScript 应用的双向编解码与领域模型层基础库，核心包位于 `packages/modvia`（架构与目录边界见 `docs/architecture.md`）。

## 工作原则

- 核心包保持零运行时依赖，不引入 HTTP、UI、缓存或平台耦合；第三方生态桥接（如 `@modvia/zod`）必须在独立包中通过 `peerDependencies` 承接。
- 严守单向分层：`src/shared`（无领域工具）→ `src/scalars`（零 `Codec` 耦合的纯标量计算原子）→ `src/codec`（纯粹双向编解码引擎与容器算子）→ `src/primitives`（原始标量编解码器）、`src/formats`（领域格式规则）与 `src/model`（领域模型层），下层及平级模块不得违规互引。
- 双向收敛与操作三分：严格区分跨表示变形（Morph，须给出可逆双向映射，禁引单向 `transform` 或隐式 `coerce`）、同类型规范化（Normalize，两端共同维持幂等规范形态）与域内精化（Refine / Check，进出对称守卫），统一 `-0 → 0` 零值语义，确保满足闭合律、规范不动点律与一步编码规范化律。
- 派生优于开关：通过不可变派生方法返回新定义，不引入 `partial`/`mode`/`raw` 类配置开关。
- 正向设计优先：代码与文档始终从当前一致的体系出发直接表述契约，不堆叠历史兼容补丁或返工说明；内部模块各自导出自身定义，消费方直接从定义处导入，不做中间模块二次转出（re-export）。
- 公共行为用测试锁定：新语义先补公共入口的用例，再扩展实现。
- 行为、类型推导、文档是同一次变更的完整交付物，同步更新。
- 文档一段一个主题：多主题并列的内容拆成条目列表，不把并列信息挤进长段落。

## 操作事实

- `vp run ready` 顺序为 构建 → 检查 → 测试：构建阶段同步执行 `publint` 与 `attw` 包出口体检，产物测试通过包出口消费 `dist`（含 `modvia`、`modvia/codec`、`modvia/formats`、`@modvia/json-schema` 与 `@modvia/zod`），顺序是依赖不是风格。
- `vp run bench` 构建产物后通过 `vp test bench --run` 运行基准套件（`packages/modvia/benchmarks` 与 `packages/zod/benchmarks`）；`*.bench.ts` 与常规单测隔离执行，但纳入 `vp check` 静态与类型守卫。
- 提交遵循 Conventional Commits：type/scope 用英文，subject 跟随仓库语言。

<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Running Scripts

Run TypeScript and JavaScript files with `vpx <file>`, for example `vpx ./scripts/seed.ts --dry-run`. It handles enums, decorators, JSX, and tsconfig `paths`, so do not add `tsx` or `ts-node` to run scripts. `vpx --watch <file>` reruns the file when a file it uses changes, in place of `tsx watch`. `vp node <file>` runs plain Node.js.

## Tool Versions

Run `vp toolchain` to show versions and relationships in the active Vite+
release. Add a tool name to select part of the graph. For example, run
`vp toolchain vite`. Use `--global` to ignore the local `vite-plus` package. Use
`vp why <package>` to show the package-manager dependency graph.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->
