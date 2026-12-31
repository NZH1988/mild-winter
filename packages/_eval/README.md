# @mildwinter/eval · 非产品实验脚手架（`_eval`） / Non-Product Experimental Scaffold

- **版本 / Version**：`0.0.0`（不随栈发布版本 `0.2.0` 演进）
- **包属性**：`private: true`，**非产品组件**，不对外作为游戏开发包使用
- **依赖**：`@mildwinter/enso`、`@mildwinter/runtime`、`@mildwinter/shared`

## 中文说明

`packages/_eval` 是仓库早期用于评估 ENSO 协议流程的假引擎（`src/fake-engine/`）实验脚手架，保留在仓内仅供历史评估逻辑复跑与溯源参考。它：

- **不是**协议层、运行时、物理引擎或正式评测工具的一部分（正式策略评测工具是 `@mildwinter/playtest`）；
- 其历史测试目录 `packages/_eval/tests/` 已被 `vitest.config.ts` 与 `tsconfig.json` 显式排除，不进入日常测试与类型检查收编范围；`src/` 源码仍受全仓 `tsc --noEmit` 类型检查；
- 栈组件升级与兼容性承诺不覆盖本目录。

## English

`@mildwinter/eval` (directory `packages/_eval`, version `0.0.0`) is an early **non-product** experimental scaffold built around a fake engine (`src/fake-engine/`) to re-run historical protocol flow experiments. It is **not** part of the shipping stack: use `@mildwinter/enso` for the protocol and `@mildwinter/playtest` for strategy evaluation. Its `tests/` directory is explicitly excluded from default `vitest` and `tsconfig` includes, while `src/` still passes the repository-wide `tsc --noEmit` check. No compatibility guarantees apply to this directory.
