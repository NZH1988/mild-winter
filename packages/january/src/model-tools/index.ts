/**
 * January 公共建模工具（阶段十五 W-250 · B8 最小公共化）
 *
 * 从已验证的纯代码资产抽出**通用、无游戏专属规则**的最小面：
 * - `mesh.ts`：网格原语（box/ellipsoid/torus/管/参数曲面）+ 合并/变换/抛光 + 结构自检；
 * - `glb.ts`：GLB 2.0 打包（支持 COLOR_0 顶点色、多 primitive、uint32 大网格；旧式输入字节不变）；
 * - `review.ts`：多机位审阅辅助（包围盒 → 标准机位 → view/projection → 点投影可见性）。
 *
 * 明确**不提供**（留在游戏侧）：建筑配色/POI/道路等规则内容、角色 hero/scarf 专用几何、车轮弧形挡泥板、
 * 浏览器取证脚本（无头 Edge + CDP 属证据侧，避免把取证路径焊进引擎）。
 *
 * 向量/矩阵**不在此重复实现**：直接用 `@mildwinter/january` 的 `Vec3`/`Mat4`/`vec3`/`norm3`/`multiplyMat4`/`transformPoint` 等。
 *
 * 用法（新游戏不再重造建模脚手架）：
 * ```ts
 * import { boxMesh, buildGLB, orbitReviewShots, shotMatrices } from '@mildwinter/january';
 * const { bytes } = buildGLB([{ name: 'root' }, { name: 'crate', parent: 'root', mesh: boxMesh(1, 1, 1), color: [0.8, 0.5, 0.2, 1] }]);
 * const shots = orbitReviewShots(boundsOfMeshes([boxMesh(1, 1, 1)]));
 * ```
 */

export * from './mesh.js';
export * from './glb.js';
export * from './review.js';
