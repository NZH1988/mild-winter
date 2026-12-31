/**
 * 示例 · 用公共建模工具做一个带顶点色的箱子并出多机位审阅机位（阶段十五 W-250 · B8）
 *
 * 运行：`node node_modules/vitest/vitest.mjs run packages/january/examples/model-tools`
 *
 * 演示五件事（全部只用 `@mildwinter/january` 公开面，不依赖鹈鹕任何专用代码）：
 * 1. `boxMesh` / `ellipsoid` 等参数化几何直接生成网格；
 * 2. `buildGLB` 打包（含 COLOR_0 顶点色 + 多 primitive）；
 * 3. `parseGLB` 回读校验（同一包内闭环）；
 * 4. `boundsOfMeshes` + `orbitReviewShots` 自动出 6 个机位；
 * 5. `shotMatrices` / `projectPoint` 做无头审阅断言的地基。
 */
import {
  boundsOfMeshes,
  boxMesh,
  buildGLB,
  ellipsoid,
  orbitReviewShots,
  parseGLB,
  projectPoint,
  shotMatrices,
  type MeshPrimitive,
  type RigPartSpec,
} from '@mildwinter/january';

/** 箱子的四个角块颜色（演示逐顶点色：同一 primitive 内不同顶点不同色）。 */
export const CRATE_CORNER_COLORS = [
  [0.9, 0.6, 0.2, 1],
  [0.9, 0.6, 0.2, 1],
  [0.6, 0.4, 0.1, 1],
  [0.6, 0.4, 0.1, 1],
] as const;

/** 造一只带顶点色的木箱：箱体一个 primitive，顶上的球形封蜡另一个 primitive。 */
export function buildCrateParts(size = 1): RigPartSpec[] {
  const body = boxMesh(size, size, size);
  const vertexCount = body.pos.length / 3;
  // 每个面 4 顶点，按面循环取角块色 → 展示「一 primitive 内多色」的能力
  const vertexColors: number[] = [];
  for (let v = 0; v < vertexCount; v++) {
    const color = CRATE_CORNER_COLORS[Math.floor(v / 4) % CRATE_CORNER_COLORS.length]!;
    vertexColors.push(color[0], color[1], color[2], color[3]);
  }
  const seal: MeshPrimitive = { mesh: ellipsoid(size * 0.22, size * 0.18, size * 0.22, 16, 10, [0, size * 0.55, 0]), color: [0.85, 0.15, 0.1, 1] };
  return [
    { name: 'root' },
    {
      name: 'crate',
      parent: 'root',
      primitives: [
        { mesh: body, vertexColors, color: [1, 1, 1, 1] },
        seal,
      ],
    },
  ];
}

export interface CrateSummary {
  readonly glbBytes: number;
  readonly nodeNames: readonly string[];
  readonly submeshCount: number;
  readonly hasVertexColors: boolean;
  readonly shotNames: readonly string[];
  readonly shotCount: number;
  readonly centerPixel: { readonly x: number; readonly y: number };
}

/** 走完整链路并回一份可断言的摘要。 */
export function buildAndReviewCrate(size = 1): CrateSummary {
  const parts = buildCrateParts(size);
  const { bytes, order } = buildGLB(parts);
  const model = parseGLB(bytes);
  const node = model.nodes.find((n) => n.name === 'crate')!;
  const meshes = node.submeshes ?? (node.mesh ? [node.mesh] : []);
  const bounds = boundsOfMeshes([boxMesh(size, size, size)]);
  const shots = orbitReviewShots(bounds);
  const front = shots.find((s) => s.name === 'front')!;
  const projected = projectPoint(front, { x: 0, y: 0, z: 0 });
  // 顺带证明矩阵可直接取出（任何 GL 管线/断言都可用）
  const matrices = shotMatrices(front);
  if (matrices.viewProjection.length !== 16) throw new Error('viewProjection 形状异常');
  return {
    glbBytes: bytes.byteLength,
    nodeNames: [...order],
    submeshCount: meshes.length,
    hasVertexColors: meshes.some((m) => m.colors !== undefined),
    shotNames: shots.map((s) => s.name),
    shotCount: shots.length,
    centerPixel: { x: projected.pixel.x, y: projected.pixel.y },
  };
}
