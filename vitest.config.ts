import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';

const pkg = (path: string): string => fileURLToPath(new URL(`./packages/${path}`, import.meta.url));

/**
 * W-160：`games/*` 与 `templates/engine/december-provider` 的 `@mildwinter/*` 解析不依赖
 * 各包 node_modules 手工链接；与根 tsconfig `paths` 保持同表。
 * W-188：同表覆盖 `templates/engine/november-provider`（通用 November Provider 模板）。
 */
const workspaceAliases = [
  { find: /^@mildwinter\/december\/enso$/, replacement: pkg('december/src/enso/index.ts') },
  { find: /^@mildwinter\/december$/, replacement: pkg('december/src/index.ts') },
  { find: /^@mildwinter\/enso$/, replacement: pkg('enso/src/index.ts') },
  { find: /^@mildwinter\/january$/, replacement: pkg('january/src/index.ts') },
  { find: /^@mildwinter\/january\/enso$/, replacement: pkg('january/src/enso/index.ts') },
  { find: /^@mildwinter\/november\/enso$/, replacement: pkg('november/src/enso/index.ts') },
  { find: /^@mildwinter\/november$/, replacement: pkg('november/index.ts') },
  { find: /^@mildwinter\/runtime$/, replacement: pkg('runtime/src/index.ts') },
  { find: /^@mildwinter\/shared\/canonicalize$/, replacement: pkg('shared/src/canonicalize/index.ts') },
  { find: /^@mildwinter\/shared\/prng$/, replacement: pkg('shared/src/prng/index.ts') },
  { find: /^@mildwinter\/shared\/i18n$/, replacement: pkg('shared/src/i18n/index.ts') },
  { find: /^@mildwinter\/shared\/persistence$/, replacement: pkg('shared/src/persistence/index.ts') },
  { find: /^@mildwinter\/shared\/audio$/, replacement: pkg('shared/src/audio/index.ts') },
  { find: /^@mildwinter\/shared\/rpg$/, replacement: pkg('shared/src/rpg/index.ts') },
  { find: /^@mildwinter\/shared\/pointer-input$/, replacement: pkg('shared/src/pointer-input/index.ts') },
  { find: /^@mildwinter\/shared\/time$/, replacement: pkg('shared/src/time/index.ts') },
  { find: /^@mildwinter\/shared\/minimal-dom$/, replacement: pkg('shared/src/minimal-dom/index.ts') }, // W-177
  { find: /^@mildwinter\/shared\/errors$/, replacement: pkg('shared/src/errors/index.ts') }, // W-263
  { find: /^@mildwinter\/shared\/renderer$/, replacement: pkg('shared/src/renderer/index.ts') }, // W-269
  { find: /^@mildwinter\/shared\/projection-guards$/, replacement: pkg('shared/src/projection-guards/index.ts') }, // W-271
];

export default defineConfig({
  resolve: {
    alias: workspaceAliases,
  },
  test: {
    include: [
      'packages/*/tests/**/*.test.ts',
      'packages/*/examples/**/tests/**/*.test.ts',
      'games/*/tests/**/*.test.ts',
      'templates/engine/december-provider/tests/**/*.test.ts',
      'templates/engine/november-provider/tests/**/*.test.ts',
      'templates/engine/january-provider/tests/**/*.test.ts', // W-287：最小 January Provider 模板
      'templates/engine/custom-provider/tests/**/*.test.ts', // W-288：纯 ENSO 自写 Provider 最小骨架
      // W-178：独立素材合规校验器测试（scripts/lib/asset-compliance.mjs）。
      'scripts/**/*.test.mjs',
    ],
    // W-168：fixtures/ 是只读快照区（阶段四成功样本 frost-dash 原样入仓，见 fixtures/README.md）。
    // include 白名单本不含 fixtures/**，此 exclude 把排除规则显式固定下来，防未来 include 扩展误收；
    // verify.mjs 侧的 W-168 规则与断言与此同源。
    // W-230：_eval/tests 的 W-109 历史实验（exp1~exp4）已原样归档，显式排除防空/恒真断言再入门禁；
    // w137 有真实契约价值，已迁至 packages/enso/tests/ 继续进门禁。
    exclude: [...configDefaults.exclude, 'fixtures/**', 'packages/_eval/tests/**'],
    environment: 'node',
  },
});
