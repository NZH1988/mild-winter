/** 物理积分 - 速度/位置更新、重力、阻力、移动平台 */

import type { PhysicsBody, Vec2, Platform } from '../types';

export const GRAVITY = 1500;        // px/s^2
export const TERMINAL_VELOCITY = 800; // px/s
export const AIR_DRAG = 0.001;      // 空气阻力系数
export const GROUND_DRAG = 0.9;     // 地面摩擦（每帧乘数）

/** 积分单步（固定时间步） */
export function integrateBody(body: PhysicsBody, dt: number, gravity: Vec2 = { x: 0, y: GRAVITY }): PhysicsBody {
  if (body.mass === 0) return body; // 静态体不积分
  
  const next = { ...body };
  
  // 1. 记录前一帧位置（用于连续碰撞/插值）
  next.prevPos = { ...body.pos };
  
  // 2. 施加重力
  next.vel.x += gravity.x * dt;
  next.vel.y += gravity.y * dt;
  
  // 3. 施加加速度
  next.vel.x += body.acc.x * dt;
  next.vel.y += body.acc.y * dt;
  next.acc = { x: 0, y: 0 }; // 清零加速度
  
  // 4. 空气阻力
  if (!body.grounded) {
    const drag = 1 - AIR_DRAG * dt * 60; // 归一化到 60Hz
    next.vel.x *= drag;
    next.vel.y *= drag;
  }
  
  // 5. 终端速度限制
  const speed = Math.hypot(next.vel.x, next.vel.y);
  if (speed > TERMINAL_VELOCITY) {
    const scale = TERMINAL_VELOCITY / speed;
    next.vel.x *= scale;
    next.vel.y *= scale;
  }
  
  // 6. 位置更新
  next.pos.x += next.vel.x * dt;
  next.pos.y += next.vel.y * dt;
  
  // 7. 移动平台跟随
  if (body.platformId) {
    // 实际在 resolve 阶段处理平台位移
  }
  
  return next;
}

/** 施加冲量（瞬间速度变化） */
export function applyImpulse(body: PhysicsBody, impulse: Vec2): PhysicsBody {
  if (body.mass === 0) return body;
  const next = { ...body };
  next.vel.x += impulse.x * body.invMass;
  next.vel.y += impulse.y * body.invMass;
  return next;
}

/** 施加力（持续作用，下一帧积分时生效） */
export function applyForce(body: PhysicsBody, force: Vec2): PhysicsBody {
  if (body.mass === 0) return body;
  const next = { ...body };
  next.acc.x += force.x * body.invMass;
  next.acc.y += force.y * body.invMass;
  return next;
}

/** 设置速度（直接控制，如跳跃/冲刺） */
export function setVelocity(body: PhysicsBody, vel: Vec2): PhysicsBody {
  const next = { ...body };
  next.vel = { ...vel };
  return next;
}

/** 添加速度（保持原有分量） */
export function addVelocity(body: PhysicsBody, delta: Vec2): PhysicsBody {
  const next = { ...body };
  next.vel.x += delta.x;
  next.vel.y += delta.y;
  return next;
}

/** 地面摩擦（着地时每帧应用） */
export function applyGroundFriction(body: PhysicsBody, dt: number): PhysicsBody {
  if (!body.grounded || Math.abs(body.vel.x) < 0.1) return body;
  const next = { ...body };
  const friction = Math.pow(GROUND_DRAG, dt * 60); // 归一化
  next.vel.x *= friction;
  if (Math.abs(next.vel.x) < 1) next.vel.x = 0;
  return next;
}

/** 移动平台积分 */
export function integratePlatform(platform: Platform, dt: number): Platform {
  if (platform.path.length < 2) return platform;
  
  const next = { ...platform };
  const totalLength = pathLength(platform.path);
  if (totalLength === 0) return next;
  
  const speed = platform.speed * dt;
  next.pathOffset = (platform.pathOffset || 0) + speed;
  
  // 循环/往返处理
  if (next.pathOffset >= totalLength) {
    if (platform.loop) {
      next.pathOffset = next.pathOffset % totalLength;
    } else {
      next.pathOffset = totalLength;
      // 到达终点，等待 waitTime 后反向
      // 简化：实际需要状态机
    }
  }
  
  // 计算当前位置
  next.prevCurrentPos = platform.currentPos ? { ...platform.currentPos } : { x: 0, y: 0 };
  next.currentPos = getPointOnPath(platform.path, next.pathOffset);

  return next;
}

function pathLength(path: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i]!;
    const b = path[i - 1]!;
    len += Math.hypot(a.x - b.x, a.y - b.y);
  }
  return len;
}

function getPointOnPath(path: Vec2[], offset: number): Vec2 {
  let remaining = offset;
  for (let i = 1; i < path.length; i++) {
    const cur = path[i]!;
    const prev = path[i - 1]!;
    const segLen = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    if (remaining <= segLen) {
      const t = remaining / segLen;
      return {
        x: prev.x + (cur.x - prev.x) * t,
        y: prev.y + (cur.y - prev.y) * t,
      };
    }
    remaining -= segLen;
  }
  return path[path.length - 1] ?? { x: 0, y: 0 };
}

/** 单向平台检查 */
export function checkOneWayPlatform(body: PhysicsBody, platform: { aabb: any; oneWay: boolean; oneWayDir: string }): boolean {
  if (!platform.oneWay) return true;
  const prevBottom = body.prevPos.y + body.aabb.max.y;
  const platformTop = platform.aabb.min.y;
  
  // 只能从上往下穿过
  if (platform.oneWayDir === 'up') {
    return prevBottom <= platformTop;
  }
  return true;
}