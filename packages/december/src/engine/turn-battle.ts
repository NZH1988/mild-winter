// W-136（D-026 三）：归一化收成 shared 一份，四套实现统一指向这里。
import { stableStringify as sharedStableStringify, checksumOf as sharedChecksumOf } from '@mildwinter/shared/canonicalize';
import { decemberError } from '../errors.js';

export const TURN_BATTLE_VERSION = '0.6.0';

export interface GridPos {
  x: number;
  y: number;
}

export interface TurnUnitConfig {
  id: string;
  name: string;
  team: number;
  x: number;
  y: number;
  maxHp: number;
  attack: number;
  range: number;
  speed?: number;
  initiative: number;
  maxAp?: number;
}

export interface TurnUnit extends TurnUnitConfig {
  hp: number;
  ap: number;
  maxAp: number;
  speed: number;
  guarding: boolean;
  alive: boolean;
}

export interface TurnSkill {
  id: string;
  name: string;
  apCost: number;
  damage: number;
  heal: number;
  range: number;
}

export interface TurnBattleConfig {
  width: number;
  height: number;
  playerTeam?: number;
  units: TurnUnitConfig[];
  blocked?: string[];
  skills?: Record<string, TurnSkill>;
  attackApCost?: number;
  guardApCost?: number;
  guardDamageMultiplier?: number;
}

export type TurnCommand =
  | { type: 'move'; unitId: string; x: number; y: number }
  | { type: 'attack'; unitId: string; targetId: string }
  | { type: 'skill'; unitId: string; targetId: string; skillId: string }
  | { type: 'guard'; unitId: string }
  | { type: 'wait'; unitId: string };

export type TurnAction = TurnCommand;

export interface TurnEvent {
  type: 'move' | 'damage' | 'heal' | 'guard' | 'wait' | 'round' | 'victory';
  unitId?: string;
  targetId?: string;
  amount?: number;
}

export interface TurnCommandResult {
  accepted: boolean;
  reason?: string;
  events: TurnEvent[];
}

export interface TurnBattleState {
  phase: 'active' | 'won' | 'lost' | 'draw';
  round: number;
  turnIndex: number;
  order: string[];
  activeUnitId: string | null;
  units: TurnUnit[];
}

export interface TurnMoveOption {
  x: number;
  y: number;
  cost: number;
  path: GridPos[];
}

interface RequiredTurnConfig {
  width: number;
  height: number;
  playerTeam: number;
  units: TurnUnitConfig[];
  blocked: string[];
  skills: Record<string, TurnSkill>;
  attackApCost: number;
  guardApCost: number;
  guardDamageMultiplier: number;
}

interface TurnSnapshotPayload {
  config: RequiredTurnConfig;
  state: TurnBattleState;
}

export interface TurnSnapshot extends TurnSnapshotPayload {
  checksum: number;
}

export interface TurnReplay {
  version: string;
  initialSnapshot: TurnSnapshot;
  commands: TurnCommand[];
  checksums: number[];
  finalChecksum: number;
}

/**
 * W-136（D-026 三）：归一化收成 shared 一份。
 *
 * 本文件原先自带 `stableSerialize`，即工单 §〇 表里的**第 4 套**——**原工单完全没提**，
 * 也是四套里最难看的一处：它与第 3 套（`core.ts` 的 `canonicalize`）**同在 december 包内**，
 * 即时制指纹能区分坏值、回合制指纹却对坏值瞎。
 *
 * 【旧口径（已废弃）】非对象原语直接 `JSON.stringify(value) ?? 'null'`：
 * `JSON.stringify(Infinity)` = `"null"`、`JSON.stringify(undefined)` = `undefined` → `?? 'null'` → `'null'`
 * ——非有限数 / undefined / null **三者塌成同一串**，指纹结构性失明；bigint 则直接**抛异常**；
 * Set / Map 落进对象分支塌成 `{}` 丢数据。
 *
 * 【新口径】shared 显式标记。哈希循环（FNV-1a）与旧实现逐字相同，本单只换归一化那一层。
 *
 * 【后果】回合制 checksum 对含坏值 / 容器 / bigint 的快照会变——见 W-136 报告（验收 4）。
 */
function stableSerialize(value: unknown): string {
  return sharedStableStringify(value);
}

/** W-139 测试出口（仅测试用，非公开 API）：回合制归一化入口，供五方同源直接比对。 */
export const __stableSerializeForTest = stableSerialize;

export function turnChecksum(value: unknown): number {
  return sharedChecksumOf(value);
}

const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function posKey(x: number, y: number): string {
  return `${x},${y}`;
}

function manhattan(a: GridPos, b: GridPos): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

export class TurnBattle {
  state: TurnBattleState;

  private config: RequiredTurnConfig;
  private blocked: Set<string>;
  private recording = false;
  private recordedCommands: TurnCommand[] = [];
  private recordedChecksums: number[] = [];
  private replayInitialSnapshot: TurnSnapshot | null = null;

  constructor(config: TurnBattleConfig) {
    if (!Number.isInteger(config.width) || !Number.isInteger(config.height) || config.width < 1 || config.height < 1) {
      throw new Error('回合战场宽高必须是正整数');
    }
    if (!Array.isArray(config.units) || config.units.length === 0) throw new Error('回合战场至少需要一个单位');
    if (!Number.isInteger(config.playerTeam ?? 0)) throw new Error('玩家阵营必须是整数');
    const blocked = [...new Set(config.blocked ?? [])];
    const blockedTiles = new Set<string>();
    for (const tile of blocked) {
      const match = /^(\d+),(\d+)$/.exec(tile);
      if (!match) throw decemberError(`回合阻挡格无效: ${tile}`, 'turn-blocked-tile-invalid');
      const x = Number(match[1]);
      const y = Number(match[2]);
      if (x >= config.width || y >= config.height) throw new Error(`回合阻挡格越界: ${tile}`);
      blockedTiles.add(posKey(x, y));
    }
    const ids = new Set<string>();
    const occupied = new Set<string>();
    for (const unit of config.units) {
      if (!unit.id || ids.has(unit.id)) throw new Error(`回合单位 ID 无效或重复: ${unit.id}`);
      ids.add(unit.id);
      if (!Number.isInteger(unit.x) || !Number.isInteger(unit.y)
        || unit.x < 0 || unit.y < 0 || unit.x >= config.width || unit.y >= config.height) {
        throw new Error(`回合单位越界: ${unit.id}`);
      }
      if (occupied.has(posKey(unit.x, unit.y))) throw decemberError(`回合单位占位冲突: ${unit.id}`, 'turn-unit-occupied');
      if (blockedTiles.has(posKey(unit.x, unit.y))) throw decemberError(`回合单位位于阻挡格: ${unit.id}`, 'turn-unit-on-blocked-tile');
      occupied.add(posKey(unit.x, unit.y));
      if (!Number.isInteger(unit.maxHp) || unit.maxHp < 1) throw new Error(`回合单位最大生命无效: ${unit.id}`);
      if (!Number.isInteger(unit.team)) throw new Error(`回合单位阵营无效: ${unit.id}`);
      if (!Number.isInteger(unit.attack) || unit.attack < 0) throw new Error(`回合单位攻击无效: ${unit.id}`);
      if (!Number.isInteger(unit.range) || unit.range < 0) throw new Error(`回合单位射程无效: ${unit.id}`);
      if (!Number.isInteger(unit.initiative)) throw new Error(`回合单位先攻无效: ${unit.id}`);
      if (unit.maxAp !== undefined && (!Number.isInteger(unit.maxAp) || unit.maxAp < 1)) throw decemberError(`回合单位 AP 无效: ${unit.id}`, 'turn-unit-ap-invalid');
      if (unit.speed !== undefined && (!Number.isInteger(unit.speed) || unit.speed < 1)) throw new Error(`回合单位移动力无效: ${unit.id}`);
    }
    const attackApCost = config.attackApCost ?? 2;
    const guardApCost = config.guardApCost ?? 1;
    const guardDamageMultiplier = config.guardDamageMultiplier ?? 0.5;
    if (!Number.isInteger(attackApCost) || attackApCost < 1) throw new Error('攻击 AP 消耗必须是正整数');
    if (!Number.isInteger(guardApCost) || guardApCost < 1) throw new Error('防御 AP 消耗必须是正整数');
    if (!Number.isFinite(guardDamageMultiplier) || guardDamageMultiplier < 0 || guardDamageMultiplier > 1) {
      throw new Error('防御伤害系数必须在 0~1 之间');
    }
    this.config = {
      width: config.width,
      height: config.height,
      playerTeam: config.playerTeam ?? 0,
      units: structuredClone(config.units),
      blocked,
      skills: structuredClone(config.skills ?? {}),
      attackApCost,
      guardApCost,
      guardDamageMultiplier,
    };
    for (const [key, skill] of Object.entries(this.config.skills)) {
      if (!skill || key !== skill.id) throw decemberError(`回合技能 ID 与配置键不一致: ${key}`, 'turn-skill-id-mismatch');
      if (!Number.isInteger(skill.apCost) || skill.apCost < 0 || !Number.isInteger(skill.range) || skill.range < 0) {
        throw new Error(`回合技能配置无效: ${skill.id}`);
      }
      if (!Number.isFinite(skill.damage) || skill.damage < 0 || !Number.isFinite(skill.heal) || skill.heal < 0) {
        throw new Error(`回合技能数值无效: ${skill.id}`);
      }
    }
    this.blocked = new Set(this.config.blocked);
    this.state = {
      phase: 'active',
      round: 0,
      turnIndex: 0,
      order: [],
      activeUnitId: null,
      units: this.config.units.map(unit => ({
        ...structuredClone(unit),
        hp: unit.maxHp,
        ap: unit.maxAp ?? 3,
        maxAp: unit.maxAp ?? 3,
        speed: unit.speed ?? 3,
        guarding: false,
        alive: true,
      })),
    };
    this.checkVictory();
    if (this.state.phase === 'active') this.startRound();
  }

  get activeUnit(): TurnUnit | null {
    return this.unit(this.state.activeUnitId);
  }

  actions(unitId = this.state.activeUnitId): TurnAction[] {
    const unit = this.unit(unitId);
    if (!unit || this.state.phase !== 'active' || unit.id !== this.state.activeUnitId) return [];
    const actions: TurnAction[] = this.availableMoves(unit.id).map(move => ({
      type: 'move', unitId: unit.id, x: move.x, y: move.y,
    }));
    for (const target of this.state.units) {
      if (!target.alive || target.team === unit.team) continue;
      if (unit.ap >= this.config.attackApCost && this.canTarget(unit, target, unit.range)) {
        actions.push({ type: 'attack', unitId: unit.id, targetId: target.id });
      }
      for (const skill of Object.values(this.config.skills)) {
        if (skill.damage <= 0 && skill.heal <= 0) continue;
        if (unit.ap < skill.apCost || !this.canTarget(unit, target, skill.range)) continue;
        actions.push({ type: 'skill', unitId: unit.id, targetId: target.id, skillId: skill.id });
      }
    }
    for (const target of this.state.units) {
      if (!target.alive || target.team !== unit.team) continue;
      for (const skill of Object.values(this.config.skills)) {
        if (skill.heal <= 0 || target.hp >= target.maxHp) continue;
        if (unit.ap >= skill.apCost && this.canTarget(unit, target, skill.range)) {
          actions.push({ type: 'skill', unitId: unit.id, targetId: target.id, skillId: skill.id });
        }
      }
    }
    if (unit.ap >= this.config.guardApCost) actions.push({ type: 'guard', unitId: unit.id });
    actions.push({ type: 'wait', unitId: unit.id });
    return actions;
  }

  act(command: TurnCommand): TurnCommandResult {
    return this.submit(command);
  }

  submit(command: TurnCommand): TurnCommandResult {
    const rejected = (reason: string): TurnCommandResult => ({ accepted: false, reason, events: [] });
    if (!command || typeof command !== 'object') return rejected('回合命令无效');
    if (this.state.phase !== 'active') return rejected('战斗已经结束');
    const unit = this.unit(command.unitId);
    if (!unit || !unit.alive) return rejected('行动单位不存在或已失去战斗力');
    if (unit.id !== this.state.activeUnitId) return rejected('当前不是该单位的回合');

    const events: TurnEvent[] = [];
    if (command.type === 'move') {
      const move = this.availableMoves(unit.id).find(option => option.x === command.x && option.y === command.y);
      if (!move) return rejected('目标不可达、被占用或 AP 不足');
      unit.x = move.x;
      unit.y = move.y;
      unit.ap -= move.cost;
      events.push({ type: 'move', unitId: unit.id, amount: move.cost });
    } else if (command.type === 'attack') {
      if (unit.ap < this.config.attackApCost) return rejected('攻击 AP 不足');
      const target = this.unit(command.targetId);
      if (!target || !target.alive || target.team === unit.team) return rejected('攻击目标无效');
      if (!this.canTarget(unit, target, unit.range)) return rejected('目标超出射程或视线被遮挡');
      unit.ap -= this.config.attackApCost;
      events.push(...this.applyDamage(unit, target, unit.attack));
    } else if (command.type === 'skill') {
      const skill = this.config.skills[command.skillId];
      if (!skill) return rejected('技能不存在');
      if (unit.ap < skill.apCost) return rejected('技能 AP 不足');
      const target = this.unit(command.targetId);
      if (!target || !target.alive) return rejected('技能目标无效');
      const hostile = target.team !== unit.team;
      if ((hostile && skill.damage <= 0) || (!hostile && skill.heal <= 0)) return rejected('技能不能对该目标使用');
      if (!this.canTarget(unit, target, skill.range)) return rejected('技能目标超出射程或视线被遮挡');
      unit.ap -= skill.apCost;
      if (hostile) events.push(...this.applyDamage(unit, target, skill.damage));
      if (target.alive && skill.heal > 0) {
        const amount = Math.min(skill.heal, target.maxHp - target.hp);
        target.hp += amount;
        events.push({ type: 'heal', unitId: unit.id, targetId: target.id, amount });
      }
    } else if (command.type === 'guard') {
      if (unit.ap < this.config.guardApCost) return rejected('防御 AP 不足');
      unit.ap -= this.config.guardApCost;
      unit.guarding = true;
      events.push({ type: 'guard', unitId: unit.id });
      this.endTurn(events);
    } else if (command.type === 'wait') {
      events.push({ type: 'wait', unitId: unit.id });
      this.endTurn(events);
    } else {
      return rejected('未知回合命令');
    }

    this.checkVictory(events);
    if (this.state.phase === 'active' && unit.ap <= 0 && command.type !== 'guard' && command.type !== 'wait') {
      this.endTurn(events);
    }
    this.record(structuredClone(command));
    return { accepted: true, events };
  }

  availableMoves(unitId = this.state.activeUnitId): TurnMoveOption[] {
    const unit = this.unit(unitId);
    if (!unit || !unit.alive || this.state.phase !== 'active' || unit.id !== this.state.activeUnitId) return [];
    const maxCost = Math.min(unit.ap, unit.speed);
    const queue: Array<{ x: number; y: number; cost: number; path: GridPos[] }> = [{
      x: unit.x, y: unit.y, cost: 0, path: [],
    }];
    const best = new Map<string, number>([[posKey(unit.x, unit.y), 0]]);
    const options: TurnMoveOption[] = [];
    for (let index = 0; index < queue.length; index++) {
      const current = queue[index]!;
      if (current.cost > 0) options.push({ x: current.x, y: current.y, cost: current.cost, path: current.path });
      if (current.cost >= maxCost) continue;
      for (const [dx, dy] of DIRECTIONS) {
        const x = current.x + dx;
        const y = current.y + dy;
        const key = posKey(x, y);
        const cost = current.cost + 1;
        if (!this.inBounds(x, y) || this.isBlocked(x, y, unit.id) || cost > maxCost) continue;
        if ((best.get(key) ?? Infinity) <= cost) continue;
        best.set(key, cost);
        queue.push({ x, y, cost, path: [...current.path, { x, y }] });
      }
    }
    return options.sort((a, b) => a.cost - b.cost || a.y - b.y || a.x - b.x);
  }

  hasLineOfSight(from: GridPos, to: GridPos): boolean {
    let x = from.x;
    let y = from.y;
    const dx = Math.abs(to.x - x);
    const dy = Math.abs(to.y - y);
    const sx = x < to.x ? 1 : -1;
    const sy = y < to.y ? 1 : -1;
    let error = dx - dy;
    while (x !== to.x || y !== to.y) {
      const doubled = error * 2;
      if (doubled > -dy) { error -= dy; x += sx; }
      if (doubled < dx) { error += dx; y += sy; }
      if (x === to.x && y === to.y) break;
      if (this.blocked.has(posKey(x, y))) return false;
    }
    return true;
  }

  createSnapshot(): TurnSnapshot {
    const payload = this.payload();
    return { ...payload, checksum: turnChecksum(payload) };
  }

  restoreSnapshot(snapshot: TurnSnapshot): void {
    const payload: TurnSnapshotPayload = { config: snapshot.config, state: snapshot.state };
    if (turnChecksum(payload) !== snapshot.checksum) throw decemberError('回合快照校验失败', 'turn-snapshot-checksum-mismatch');
    this.restorePayload(payload);
    this.recording = false;
    this.recordedCommands = [];
    this.recordedChecksums = [];
    this.replayInitialSnapshot = null;
  }

  startRecording(): void {
    this.recording = true;
    this.recordedCommands = [];
    this.recordedChecksums = [this.computeChecksum()];
    this.replayInitialSnapshot = this.createSnapshot();
  }

  stopRecording(): TurnReplay {
    this.recording = false;
    return structuredClone({
      version: TURN_BATTLE_VERSION,
      initialSnapshot: this.replayInitialSnapshot ?? this.createSnapshot(),
      commands: this.recordedCommands,
      checksums: this.recordedChecksums.length ? this.recordedChecksums : [this.computeChecksum()],
      finalChecksum: this.computeChecksum(),
    });
  }

  replay(data: TurnReplay, validateChecksums = true): void {
    if (data.version !== TURN_BATTLE_VERSION) throw new Error(`不支持的回合回放版本: ${data.version}`);
    if (data.checksums.length !== data.commands.length + 1) throw new Error('回合回放校验和数量不匹配');
    this.restoreSnapshot(data.initialSnapshot);
    if (validateChecksums && this.computeChecksum() !== data.checksums[0]) throw new Error('回合回放初始校验失败');
    for (let i = 0; i < data.commands.length; i++) {
      const result = this.submit(data.commands[i]!);
      if (!result.accepted) throw new Error(`回合回放命令被拒绝: ${i + 1} ${result.reason}`);
      if (validateChecksums && this.computeChecksum() !== data.checksums[i + 1]) {
        throw decemberError(`回合回放校验失败: 命令 ${i + 1}`, 'turn-replay-command-checksum-mismatch');
      }
    }
    if (validateChecksums && this.computeChecksum() !== data.finalChecksum) throw new Error('回合回放最终校验失败');
  }

  computeChecksum(): number {
    return turnChecksum(this.payload());
  }

  private payload(): TurnSnapshotPayload {
    return { config: structuredClone(this.config), state: structuredClone(this.state) };
  }

  private restorePayload(payload: TurnSnapshotPayload): void {
    this.config = structuredClone(payload.config);
    this.blocked = new Set(this.config.blocked);
    this.state = structuredClone(payload.state);
  }

  private unit(id: string | null): TurnUnit | null {
    return id === null ? null : this.state.units.find(unit => unit.id === id) ?? null;
  }

  private inBounds(x: number, y: number): boolean {
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < this.config.width && y < this.config.height;
  }

  private isBlocked(x: number, y: number, movingUnitId: string): boolean {
    if (this.blocked.has(posKey(x, y))) return true;
    return this.state.units.some(unit => unit.alive && unit.id !== movingUnitId && unit.x === x && unit.y === y);
  }

  private canTarget(unit: TurnUnit, target: TurnUnit, range: number): boolean {
    return manhattan(unit, target) <= range && this.hasLineOfSight(unit, target);
  }

  private applyDamage(source: TurnUnit, target: TurnUnit, baseDamage: number): TurnEvent[] {
    const amount = Math.max(1, Math.ceil(baseDamage * (target.guarding ? this.config.guardDamageMultiplier : 1)));
    target.hp = Math.max(0, target.hp - amount);
    target.guarding = false;
    if (target.hp === 0) target.alive = false;
    return [{ type: 'damage', unitId: source.id, targetId: target.id, amount }];
  }

  private endTurn(events: TurnEvent[]): void {
    this.state.turnIndex++;
    while (this.state.turnIndex < this.state.order.length
      && !this.unit(this.state.order[this.state.turnIndex]!)?.alive) {
      this.state.turnIndex++;
    }
    if (this.state.turnIndex >= this.state.order.length) this.startRound(events);
    else {
      this.state.activeUnitId = this.state.order[this.state.turnIndex]!;
      const unit = this.activeUnit;
      if (unit) unit.guarding = false;
    }
  }

  private startRound(events: TurnEvent[] = []): void {
    this.state.round++;
    this.state.turnIndex = 0;
    for (const unit of this.state.units) unit.ap = unit.maxAp;
    this.state.order = this.state.units
      .filter(unit => unit.alive)
      .sort((a, b) => b.initiative - a.initiative || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(unit => unit.id);
    this.state.activeUnitId = this.state.order[0] ?? null;
    if (this.activeUnit) this.activeUnit.guarding = false;
    events.push({ type: 'round', amount: this.state.round });
  }

  private checkVictory(events: TurnEvent[] = []): void {
    const alive = this.state.units.filter(unit => unit.alive);
    if (alive.length === 0) this.state.phase = 'draw';
    else if (!alive.some(unit => unit.team === this.config.playerTeam)) this.state.phase = 'lost';
    else if (new Set(alive.map(unit => unit.team)).size === 1) this.state.phase = 'won';
    else return;
    this.state.activeUnitId = null;
    events.push({ type: 'victory', amount: this.state.phase === 'won' ? 1 : 0 });
  }

  private record(command: TurnCommand): void {
    if (!this.recording) return;
    this.recordedCommands.push(command);
    this.recordedChecksums.push(this.computeChecksum());
  }
}
