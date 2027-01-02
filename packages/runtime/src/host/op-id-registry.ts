/**
 * W-314 · HTTP 桥业务幂等键 opId 的内部登记表（不单独从包根导出工厂函数）。
 *
 * 仅由 enso-http-bridge.ts 调用：活动登记表保存 pending／applied／rejected，
 * 终态条目 FIFO 淘汰后进入有界墓碑表（unknown-expired）。载荷比较只用本地
 * 稳定键序 JSON 串精确相等，不引哈希与任何外部依赖。
 */
import type { BridgeDeliveryResult } from './enso-http-bridge.js';

/** queryOp 的五种状态（严格穷举）。 */
export type OpQueryStatus = 'pending' | 'applied' | 'rejected' | 'not-found' | 'unknown-expired';

/**
 * queryOp 返回的真实状态视图。
 *
 * 调用纪律：墓碑表受内存上限约束，被淘汰出墓碑表的超老键会返回 `not-found`。
 * 因此强制约定 `opId` 采用 `<客户端会话唯一ID>:<单调递增序号>` 格式，跨会话或
 * 跨桥实例重启绝不复用同一 `opId`。`waitMs` 只是桥等待回执的时限，
 * `ack-timeout` 永远不证明动作未执行；超时后应先 `queryOp` 核对状态，禁止盲目重发。
 */
export interface OpQueryResult {
  readonly status: OpQueryStatus;
  readonly opId: string;
  readonly cmdId?: number;
  readonly batchId?: number;
  /** 仅 applied／rejected 终态存在；返回浅拷贝，不暴露内部可变引用。 */
  readonly result?: BridgeDeliveryResult;
  /** 仅 pending 且原 waiter 曾因 ack-timeout 超时返回时为 true。 */
  readonly timedOut?: boolean;
}

/** 活动表条目（桥只读视图）。 */
export interface ActiveOpRecord {
  readonly opId: string;
  readonly type: 'act' | 'reset';
  readonly fingerprint: string;
  readonly cmdId: number;
  readonly batchId: number;
  readonly status: 'pending' | 'applied' | 'rejected';
  readonly result?: BridgeDeliveryResult;
  readonly timedOut: boolean;
}

export interface OpIdRegistry {
  hasTombstone(opId: string): boolean;
  getActive(opId: string): ActiveOpRecord | undefined;
  /** 为新 opId 准备位置：满员时只淘汰最老已终结条目并移入墓碑；全 pending 返回 false。 */
  prepareForNewEntry(): boolean;
  register(input: {
    readonly opId: string;
    readonly type: 'act' | 'reset';
    readonly fingerprint: string;
    readonly cmdId: number;
    readonly batchId: number;
  }): void;
  markTimedOut(opId: string): void;
  /** 单向落定 pending → applied／rejected；已有终态或未知键不做任何翻转。 */
  settle(opId: string, status: 'applied' | 'rejected', result: BridgeDeliveryResult): void;
  query(opId: string): OpQueryResult;
}

interface MutableOpRecord {
  readonly opId: string;
  readonly type: 'act' | 'reset';
  readonly fingerprint: string;
  readonly cmdId: number;
  readonly batchId: number;
  status: 'pending' | 'applied' | 'rejected';
  result?: BridgeDeliveryResult;
  timedOut: boolean;
}

/**
 * 本地稳定键序 JSON 串：普通 JSON 对象递归键排序、数组保序，
 * 不依赖哈希或外部库，用于同 opId 的载荷精确比较。
 */
function stableJson(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const item = record[key];
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
      parts.push(`${JSON.stringify(key)}:${stableJson(item)}`);
    }
    return `{${parts.join(',')}}`;
  }
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  return 'null';
}

/** 生成「命令 type＋提交载荷」的稳定比较串。 */
export function buildOpFingerprint(type: 'act' | 'reset', payload: unknown): string {
  return `${type}\u0000${stableJson(payload)}`;
}

export function createOpIdRegistry(maxTrackedOps: number): OpIdRegistry {
  const active = new Map<string, MutableOpRecord>();
  const tombstones = new Map<string, true>();

  const addTombstone = (opId: string): void => {
    tombstones.set(opId, true);
    while (tombstones.size > maxTrackedOps) {
      const oldest = tombstones.keys().next().value;
      if (oldest === undefined) break;
      tombstones.delete(oldest);
    }
  };

  const prepareForNewEntry = (): boolean => {
    if (active.size < maxTrackedOps) return true;
    for (const [opId, entry] of active) {
      if (entry.status === 'pending') continue;
      active.delete(opId);
      addTombstone(opId);
      return true;
    }
    return false;
  };

  const register = (input: {
    readonly opId: string;
    readonly type: 'act' | 'reset';
    readonly fingerprint: string;
    readonly cmdId: number;
    readonly batchId: number;
  }): void => {
    active.set(input.opId, {
      opId: input.opId,
      type: input.type,
      fingerprint: input.fingerprint,
      cmdId: input.cmdId,
      batchId: input.batchId,
      status: 'pending',
      timedOut: false,
    });
  };

  const markTimedOut = (opId: string): void => {
    const entry = active.get(opId);
    if (entry !== undefined && entry.status === 'pending') entry.timedOut = true;
  };

  const settle = (opId: string, status: 'applied' | 'rejected', result: BridgeDeliveryResult): void => {
    const entry = active.get(opId);
    if (entry === undefined || entry.status !== 'pending') return;
    entry.status = status;
    entry.result = { ...result };
  };

  const query = (opId: string): OpQueryResult => {
    if (tombstones.has(opId)) return { status: 'unknown-expired', opId };
    const entry = active.get(opId);
    if (entry === undefined) return { status: 'not-found', opId };
    if (entry.status === 'pending') {
      return {
        status: 'pending',
        opId,
        cmdId: entry.cmdId,
        batchId: entry.batchId,
        ...(entry.timedOut ? { timedOut: true } : {}),
      };
    }
    return {
      status: entry.status,
      opId,
      cmdId: entry.cmdId,
      batchId: entry.batchId,
      ...(entry.result !== undefined ? { result: { ...entry.result } } : {}),
    };
  };

  return {
    hasTombstone: (opId) => tombstones.has(opId),
    getActive: (opId) => active.get(opId),
    prepareForNewEntry,
    register,
    markTimedOut,
    settle,
    query,
  };
}
