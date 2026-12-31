/** 窄相位碰撞检测 - SAT、圆形、多边形 */

import type { Vec2, AABB, Circle, Polygon, Contact, PhysicsBody } from '../types';
import { aabbIntersect, getWorldAABB, shouldCollide } from './aabb';

export interface CollisionResult {
  collided: boolean;
  normal: Vec2;      // 从 A 指向 B 的分离法线
  depth: number;     // 重叠深度
  point: Vec2;       // 接触点
  contacts: Contact[];
}

/** 圆形-圆形碰撞 */
export function circleCircle(a: Circle, b: Circle): CollisionResult | null {
  const dx = b.center.x - a.center.x;
  const dy = b.center.y - a.center.y;
  const dist2 = dx * dx + dy * dy;
  const rSum = a.radius + b.radius;
  if (dist2 >= rSum * rSum) return null;
  const dist = Math.sqrt(dist2);
  if (dist === 0) {
    // 同心圆，任意方向分离
    return {
      collided: true,
      normal: { x: 1, y: 0 },
      depth: rSum,
      point: { x: a.center.x + a.radius, y: a.center.y },
      contacts: [{ a: '', b: '', normal: { x: 1, y: 0 }, depth: rSum, point: { x: a.center.x + a.radius, y: a.center.y }, tangent: { x: 0, y: 1 }, friction: 0, restitution: 0 }],
    };
  }
  const nx = dx / dist;
  const ny = dy / dist;
  const depth = rSum - dist;
  const px = a.center.x + nx * a.radius;
  const py = a.center.y + ny * a.radius;
  return {
    collided: true,
    normal: { x: nx, y: ny },
    depth,
    point: { x: px, y: py },
    contacts: [{ a: '', b: '', normal: { x: nx, y: ny }, depth, point: { x: px, y: py }, tangent: { x: -ny, y: nx }, friction: 0, restitution: 0 }],
  };
}

/** AABB-AABB 碰撞（返回接触信息） */
export function aabbAABB(a: AABB, b: AABB): CollisionResult | null {
  const overlapX = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
  const overlapY = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
  if (overlapX <= 0 || overlapY <= 0) return null;
  if (overlapX < overlapY) {
    // normal 约定：从 A 指向 B（与 resolveContact 一致）
    const nx = a.min.x < b.min.x ? 1 : -1;
    const depth = overlapX;
    const py = Math.max(a.min.y, b.min.y) + Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y) * 0.5;
    return {
      collided: true,
      normal: { x: nx, y: 0 },
      depth,
      point: { x: nx === -1 ? a.max.x : b.max.x, y: py },
      contacts: [{ a: '', b: '', normal: { x: nx, y: 0 }, depth, point: { x: nx === -1 ? a.max.x : b.max.x, y: py }, tangent: { x: 0, y: 1 }, friction: 0, restitution: 0 }],
    };
  } else {
    // normal 约定：从 A 指向 B
    const ny = a.min.y < b.min.y ? 1 : -1;
    const depth = overlapY;
    const px = Math.max(a.min.x, b.min.x) + Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x) * 0.5;
    return {
      collided: true,
      normal: { x: 0, y: ny },
      depth,
      point: { x: px, y: ny === -1 ? a.max.y : b.max.y },
      contacts: [{ a: '', b: '', normal: { x: 0, y: ny }, depth, point: { x: px, y: ny === -1 ? a.max.y : b.max.y }, tangent: { x: 1, y: 0 }, friction: 0, restitution: 0 }],
    };
  }
}

/** 圆形-AABB 碰撞 */
export function circleAABB(circle: Circle, aabb: AABB): CollisionResult | null {
  // 最近点
  const closestX = Math.max(aabb.min.x, Math.min(circle.center.x, aabb.max.x));
  const closestY = Math.max(aabb.min.y, Math.min(circle.center.y, aabb.max.y));
  const dx = circle.center.x - closestX;
  const dy = circle.center.y - closestY;
  const dist2 = dx * dx + dy * dy;
  if (dist2 >= circle.radius * circle.radius) return null;
  const dist = Math.sqrt(dist2);
  if (dist === 0) {
    // 圆心在 AABB 内部，按最小穿透方向分离
    const dx1 = circle.center.x - aabb.min.x;
    const dx2 = aabb.max.x - circle.center.x;
    const dy1 = circle.center.y - aabb.min.y;
    const dy2 = aabb.max.y - circle.center.y;
    const minD = Math.min(dx1, dx2, dy1, dy2);
    if (minD === dx1) return { collided: true, normal: { x: -1, y: 0 }, depth: circle.radius - dx1, point: { x: aabb.min.x, y: circle.center.y }, contacts: [] };
    if (minD === dx2) return { collided: true, normal: { x: 1, y: 0 }, depth: circle.radius - dx2, point: { x: aabb.max.x, y: circle.center.y }, contacts: [] };
    if (minD === dy1) return { collided: true, normal: { x: 0, y: -1 }, depth: circle.radius - dy1, point: { x: circle.center.x, y: aabb.min.y }, contacts: [] };
    return { collided: true, normal: { x: 0, y: 1 }, depth: circle.radius - dy2, point: { x: circle.center.x, y: aabb.max.y }, contacts: [] };
  }
  const nx = dx / dist;
  const ny = dy / dist;
  const depth = circle.radius - dist;
  return {
    collided: true,
    normal: { x: nx, y: ny },
    depth,
    point: { x: closestX, y: closestY },
    contacts: [{ a: '', b: '', normal: { x: nx, y: ny }, depth, point: { x: closestX, y: closestY }, tangent: { x: -ny, y: nx }, friction: 0, restitution: 0 }],
  };
}

/** SAT 多边形-多边形碰撞 */
export function polygonPolygon(polyA: Polygon, polyB: Polygon): CollisionResult | null {
  let minDepth = Infinity;
  let bestNormal: Vec2 = { x: 0, y: 0 };
  
  // 检查 polyA 的所有边法线
  for (const poly of [polyA, polyB]) {
    for (let i = 0; i < poly.points.length; i++) {
      const p1 = poly.points[i]!;
      const p2 = poly.points[(i + 1) % poly.points.length]!;
      const edge = { x: p2.x - p1.x, y: p2.y - p1.y };
      const normal = { x: -edge.y, y: edge.x }; // 法线
      const len = Math.hypot(normal.x, normal.y);
      if (len === 0) continue;
      normal.x /= len; normal.y /= len;
      
      // 投影
      let minA = Infinity, maxA = -Infinity;
      for (const p of polyA.points) {
        const proj = p.x * normal.x + p.y * normal.y;
        minA = Math.min(minA, proj);
        maxA = Math.max(maxA, proj);
      }
      let minB = Infinity, maxB = -Infinity;
      for (const p of polyB.points) {
        const proj = p.x * normal.x + p.y * normal.y;
        minB = Math.min(minB, proj);
        maxB = Math.max(maxB, proj);
      }
      
      if (maxA < minB || maxB < minA) return null; // 分离轴
      
      const depth = Math.min(maxA, maxB) - Math.max(minA, minB);
      if (depth < minDepth) {
        minDepth = depth;
        bestNormal = normal;
      }
    }
  }
  
  // 确保法线从 A 指向 B
  const centerA = polygonCentroid(polyA);
  const centerB = polygonCentroid(polyB);
  const dir = { x: centerB.x - centerA.x, y: centerB.y - centerA.y };
  if (dir.x * bestNormal.x + dir.y * bestNormal.y < 0) {
    bestNormal.x = -bestNormal.x;
    bestNormal.y = -bestNormal.y;
  }
  
  // 计算接触点（简化：取重叠区域中心）
  const contacts = findPolygonContacts(polyA, polyB, bestNormal);
  
  return {
    collided: true,
    normal: bestNormal,
    depth: minDepth,
    point: contacts[0] ?? centerA,
    contacts: contacts.map(c => ({ a: '', b: '', normal: bestNormal, depth: minDepth, point: c, tangent: { x: -bestNormal.y, y: bestNormal.x }, friction: 0, restitution: 0 })),
  };
}

function polygonCentroid(poly: Polygon): Vec2 {
  let cx = 0, cy = 0;
  for (const p of poly.points) { cx += p.x; cy += p.y; }
  return { x: cx / poly.points.length, y: cy / poly.points.length };
}

function findPolygonContacts(polyA: Polygon, polyB: Polygon, normal: Vec2): Vec2[] {
  // 简化：返回两个多边形最近点的中点
  let minDist = Infinity;
  let best: Vec2 = { x: 0, y: 0 };
  for (const pa of polyA.points) {
    for (const pb of polyB.points) {
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const dist = dx * dx + dy * dy;
      if (dist < minDist) {
        minDist = dist;
        best = { x: (pa.x + pb.x) * 0.5, y: (pa.y + pb.y) * 0.5 };
      }
    }
  }
  return [best];
}

/** 统一入口：根据形状分发 */
export interface CollisionShape {
  type: 'aabb' | 'circle' | 'polygon';
  aabb: AABB;      // 世界坐标 AABB
  circle?: Circle; // 圆形
  polygon?: Polygon; // 多边形
}

export function collideShapes(shapeA: CollisionShape, shapeB: CollisionShape): CollisionResult | null {
  // 宽相位已通过 AABB 检查
  if (shapeA.type === 'circle' && shapeB.type === 'circle') {
    return circleCircle(shapeA.circle!, shapeB.circle!);
  }
  if (shapeA.type === 'aabb' && shapeB.type === 'aabb') {
    return aabbAABB(shapeA.aabb, shapeB.aabb);
  }
  if ((shapeA.type === 'circle' && shapeB.type === 'aabb') || 
      (shapeA.type === 'aabb' && shapeB.type === 'circle')) {
    const [circle, aabb] = shapeA.type === 'circle' ? [shapeA.circle!, shapeB.aabb] : [shapeB.circle!, shapeA.aabb];
    const result = circleAABB(circle, aabb);
    if (result) {
      // 确保法线从 A 指向 B
      if (shapeA.type === 'aabb') {
        result.normal.x = -result.normal.x;
        result.normal.y = -result.normal.y;
      }
    }
    return result;
  }
  if (shapeA.type === 'polygon' && shapeB.type === 'polygon') {
    return polygonPolygon(shapeA.polygon!, shapeB.polygon!);
  }
  // 圆形-多边形、AABB-多边形等简化处理：用多边形近似
  return null;
}

/** 物理体碰撞（含多形状） */
export function collideBodies(bodyA: PhysicsBody, bodyB: PhysicsBody): CollisionResult | null {
  // 宽相位：AABB 检查
  const aabbA = getWorldAABB(bodyA);
  const aabbB = getWorldAABB(bodyB);
  if (!aabbIntersect(aabbA, aabbB)) return null;
  // 碰撞过滤
  if (!shouldCollide(bodyA.collisionFilter, bodyB.collisionFilter)) return null;
  
  // 简化：单形状碰撞（后续扩展多形状）
  const shapeA: CollisionShape = { type: 'aabb', aabb: aabbA };
  const shapeB: CollisionShape = { type: 'aabb', aabb: aabbB };
  
  const result = collideShapes(shapeA, shapeB);
  if (result) {
    // 填充 body ID
    result.contacts = result.contacts.map(c => ({ ...c, a: bodyA.id, b: bodyB.id }));
  }
  return result;
}