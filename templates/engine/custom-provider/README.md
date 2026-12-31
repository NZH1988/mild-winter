# custom — 纯 ENSO 自写 Provider 模板（W-288 · SB-04）

## 用法

仓库根执行：

```bash
node scripts/create-game.mjs <name> --engine custom
```

生成 `games/<name>/`：一个**不绑定 December/November/January 的纯 ENSO 自写 Provider 最小骨架**。

## 模板内容

| 路径 | 说明 |
|---|---|
| `src/index.ts` | 导出 `createCustomProvider()`（已包 `guardProvider` 快照出口守卫） |
| `src/provider.ts` | `CustomProvider` 类：五方法（describe / snapshot / actions / act / reset） |
| `tests/enso/provider.test.ts` | 骨架可用性测试（validateProvider / act / reset / 同 seed 确定性） |
| `page/index.html`、`page/main.ts` | 最小说明页面，不启动任何渲染或游戏循环 |
| `AGENTS.md`、`package.json`、`tsconfig.json` | 由 `create-game.mjs` 生成，不在此模板目录 |

## 依赖

只依赖 `@mildwinter/enso`（workspace），**不依赖 December/November/January**，也不强制任何 2D/3D 渲染器。可按需在生成后的 `package.json` 里补渲染包。

## 示例规则（占位）

`CustomProvider` 内置极简计数对决：`inc` 使分数 +1，`reset-score` 使分数归零；先到 10 分者胜。**这只是脚手架占位，不代表任何已完工玩法**，请按需替换 `state` 字段、动作种类与结算语义。

## 五方法契约（ENSO）

- `describe()`：宣告 `id`、`ensoVersion`、`timeModel: 'turn-based'`、`actionKinds`、`deterministic: true`、规则摘要。
- `snapshot()`：返回可 JSON 序列化的快照，不含颜色/纹理/动画等表现数据。
- `actions()`：返回当前决策点的合法动作全集。
- `act(action)`：受理后返回 `{ ok: true }`，拒绝时返回 `{ ok: false, rejected: 'unknown-kind' | 'not-playing' | … }`。
- `reset({ seed })`：回到初始状态并复位受管随机源。

更多协议细节见 `docs/01-ENSO协议规范.md`。
