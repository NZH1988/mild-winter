import type { GameEngine } from '../engine/core';
import type {
  ButtonName,
  CancelRule,
  DeterministicSnapshot,
  Entity,
  InputFrame,
} from '../types';
import { FRAME_DT } from '../animation/frame-data';
import { novemberError } from '../errors.js';

export const FIGHTING_VERSION = '0.6.0';

export type FightButton = 'jump' | 'dash' | 'attack' | 'heavy' | 'skill1' | 'skill2' | 'skill3' | 'skill4';
export type FightPhase = 'ready' | 'fighting' | 'round-over' | 'match-over';
export type FightEndReason = 'ko' | 'timeout' | 'draw';

const FIGHT_BUTTONS: readonly FightButton[] = ['jump', 'dash', 'attack', 'heavy', 'skill1', 'skill2', 'skill3', 'skill4'];

const DEFAULT_ATTACK_FRAMES: Readonly<Record<string, number>> = {
  'attack-light-1': 11,
  'attack-light-2': 11,
  'attack-light-3': 15,
  'attack-heavy': 20,
  'attack-air': 13,
};

export interface BufferedFightAction {
  button: FightButton;
  held: boolean;
  expiresAt: number;
}

export interface ActionBufferSnapshot {
  actions: BufferedFightAction[];
}

export class FightActionBuffer {
  private queues = new Map<FightButton, BufferedFightAction[]>();

  constructor(public readonly frames = 6) {
    if (!Number.isInteger(frames) || frames < 1 || frames > 60) throw new Error('格斗输入缓冲必须是 1~60 帧');
  }

  push(button: FightButton, held = false, frame = 0): void {
    const queue = this.queues.get(button) ?? [];
    if (queue.length >= 8) queue.shift();
    queue.push({ button, held, expiresAt: frame + this.frames });
    this.queues.set(button, queue);
  }

  consume(frame: number, eligible: (button: FightButton) => boolean): BufferedFightAction | null {
    for (const button of FIGHT_BUTTONS) {
      const queue = this.queues.get(button);
      if (!queue) continue;
      while (queue.length && queue[0]!.expiresAt < frame) queue.shift();
      if (queue.length === 0) {
        this.queues.delete(button);
        continue;
      }
      if (eligible(button)) {
        const action = queue.shift()!;
        if (queue.length === 0) this.queues.delete(button);
        return { ...action };
      }
    }
    return null;
  }

  clear(): void {
    this.queues.clear();
  }

  snapshot(): ActionBufferSnapshot {
    return {
      actions: FIGHT_BUTTONS.flatMap(button => (this.queues.get(button) ?? []).map(action => ({ ...action }))),
    };
  }

  restore(snapshot: ActionBufferSnapshot): void {
    this.queues.clear();
    for (const action of snapshot.actions) {
      if (!FIGHT_BUTTONS.includes(action.button)) throw new Error('格斗输入缓冲包含未知动作');
      const queue = this.queues.get(action.button) ?? [];
      queue.push({ ...action });
      this.queues.set(action.button, queue);
    }
    for (const queue of this.queues.values()) queue.sort((a, b) => a.expiresAt - b.expiresAt);
  }
}

export interface CancelContext {
  frameIndex: number;
  cancelWindow: boolean;
  lastAttackResult?: 'hit' | 'block' | 'whiff' | 'parry' | 'parry-fail';
  meter: number;
}

export function canCancelMove(
  rule: CancelRule,
  from: string,
  to: string,
  context: CancelContext
): boolean {
  if (rule.from !== from || !rule.to.includes(to)) return false;
  if (context.frameIndex < rule.window[0] || context.frameIndex > rule.window[1]) return false;
  return (rule.conditions ?? []).every(condition => {
    if (condition.type === 'on-hit') return context.lastAttackResult === 'hit';
    if (condition.type === 'on-block') return context.lastAttackResult === 'block';
    if (condition.type === 'on-whiff') return context.lastAttackResult === 'whiff';
    return context.meter >= condition.min;
  });
}

export interface FightingOptions {
  opponentId: string;
  roundFrames?: number;
  bestOf?: number;
  introFrames?: number;
  roundResetFrames?: number;
  bufferFrames?: number;
  cancelRules?: CancelRule[];
  attackFrameCounts?: Record<string, number>;
  moveMap?: Partial<Record<FightButton, string>>;
}

export interface RoundResult {
  round: number;
  winnerId: string | null;
  loserId: string | null;
  reason: FightEndReason;
  frames: number;
}

export interface FightMatchState {
  phase: FightPhase;
  round: number;
  roundFrame: number;
  transitionFrames: number;
  scores: Array<{ entityId: string; wins: number }>;
  history: RoundResult[];
  matchWinnerId: string | null;
}

interface FightSnapshotPayload {
  engine: DeterministicSnapshot;
  state: FightMatchState;
  buffer: ActionBufferSnapshot;
  config: Required<FightingOptions>;
  roundStart: FightSnapshotPayload | null;
}

export interface FightSnapshot extends FightSnapshotPayload {
  checksum: number;
}

export interface RecordedFightQueue {
  beforeInput: number;
  button: FightButton;
  held: boolean;
}

export interface FightReplay {
  version: string;
  initialSnapshot: FightSnapshot;
  inputs: Array<InputFrame | null>;
  queueActions: RecordedFightQueue[];
  checksums: number[];
  finalChecksum: number;
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (value instanceof Set) return `set:[${Array.from(value, stableSerialize).sort().join(',')}]`;
  if (value instanceof Map) {
    return `map:[${Array.from(value, ([key, item]) => `${stableSerialize(key)}:${stableSerialize(item)}`).sort().join(',')}]`;
  }
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`;
}

export function fightChecksum(value: unknown): number {
  let hash = 0x811c9dc5;
  const text = stableSerialize(value);
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function cloneInput(input: InputFrame | null | undefined, frame: number): InputFrame {
  return input
    ? structuredClone(input)
    : { frame, buttons: {} as InputFrame['buttons'], stick: { x: 0, y: 0 } };
}

export class FightMatch {
  readonly playerId: string;
  readonly buffer: FightActionBuffer;
  state: FightMatchState;

  private config: Required<FightingOptions>;
  private roundStart: FightSnapshotPayload | null = null;
  private recording = false;
  private replayInputs: Array<InputFrame | null> = [];
  private replayQueueActions: RecordedFightQueue[] = [];
  private replayChecksums: number[] = [];

  constructor(
    private readonly engine: GameEngine,
    options: FightingOptions
  ) {
    if (!engine.state.entities.has('player')) throw new Error('November 格斗模式需要 player 实体');
    if (!engine.state.entities.has(options.opponentId)) throw new Error(`格斗对手不存在: ${options.opponentId}`);
    const roundFrames = options.roundFrames ?? 60 * 99;
    const bestOf = options.bestOf ?? 3;
    const introFrames = options.introFrames ?? 60;
    const roundResetFrames = options.roundResetFrames ?? 60;
    const bufferFrames = options.bufferFrames ?? 6;
    if (!Number.isInteger(roundFrames) || roundFrames < 1) throw new Error('回合帧数必须是正整数');
    if (!Number.isInteger(bestOf) || bestOf < 1 || bestOf % 2 === 0) throw new Error('bestOf 必须是正奇数');
    if (!Number.isInteger(introFrames) || introFrames < 0) throw new Error('入场帧数必须是非负整数');
    if (!Number.isInteger(roundResetFrames) || roundResetFrames < 1) throw new Error('回合间隔帧数必须是正整数');

    this.playerId = 'player';
    this.buffer = new FightActionBuffer(bufferFrames);
    this.config = {
      opponentId: options.opponentId,
      roundFrames,
      bestOf,
      introFrames,
      roundResetFrames,
      bufferFrames,
      cancelRules: structuredClone(options.cancelRules ?? []),
      attackFrameCounts: { ...DEFAULT_ATTACK_FRAMES, ...options.attackFrameCounts },
      moveMap: structuredClone(options.moveMap ?? {}),
    };
    this.state = {
      phase: 'ready',
      round: 0,
      roundFrame: 0,
      transitionFrames: introFrames,
      scores: [
        { entityId: this.playerId, wins: 0 },
        { entityId: this.config.opponentId, wins: 0 },
      ],
      history: [],
      matchWinnerId: null,
    };
  }

  get opponentId(): string {
    return this.config.opponentId;
  }

  get player(): Entity {
    return this.entity(this.playerId);
  }

  get opponent(): Entity {
    return this.entity(this.opponentId);
  }

  get winsToWin(): number {
    return Math.floor(this.config.bestOf / 2) + 1;
  }

  winsFor(entityId: string): number {
    return this.state.scores.find(score => score.entityId === entityId)?.wins ?? 0;
  }

  queueAction(button: FightButton, held = false): void {
    this.buffer.push(button, held, this.engine.state.frame);
    if (this.recording) {
      this.replayQueueActions.push({ beforeInput: this.replayInputs.length, button, held });
    }
  }

  step(input?: InputFrame | null): void {
    if (this.state.phase === 'match-over') return;
    const source = cloneInput(input, this.engine.state.frame);

    if (this.state.phase === 'ready') {
      this.advanceTransition();
      if (this.state.transitionFrames > 0) {
        this.record(source);
        return;
      }
    }
    if (this.state.phase === 'round-over') {
      this.state.transitionFrames--;
      if (this.state.transitionFrames <= 0) this.beginNextRound();
      this.record(source);
      return;
    }

    const frameInputs = this.prepareInput(source);
    this.engine.injectInput(frameInputs);
    this.engine.update(FRAME_DT);
    this.state.roundFrame++;
    this.checkRoundEnd();
    this.record(source);
  }

  createSnapshot(): FightSnapshot {
    const payload = this.payload();
    return { ...payload, checksum: fightChecksum(payload) };
  }

  restoreSnapshot(snapshot: FightSnapshot): void {
    const payload: FightSnapshotPayload = {
      engine: snapshot.engine,
      state: snapshot.state,
      buffer: snapshot.buffer,
      config: snapshot.config,
      roundStart: snapshot.roundStart,
    };
    if (fightChecksum(payload) !== snapshot.checksum) throw novemberError('格斗快照校验失败', 'fighting-snapshot-checksum-mismatch');
    this.restorePayload(payload);
    this.recording = false;
    this.replayInputs = [];
    this.replayQueueActions = [];
    this.replayChecksums = [];
    this.replayInitialSnapshot = null;
  }

  startRecording(): void {
    this.recording = true;
    this.replayInputs = [];
    this.replayQueueActions = [];
    this.replayChecksums = [this.computeChecksum()];
    this.replayInitialSnapshot = this.createSnapshot();
  }

  stopRecording(): FightReplay {
    this.recording = false;
    return structuredClone({
      version: FIGHTING_VERSION,
      initialSnapshot: this.replayInitialSnapshot ?? this.createSnapshot(),
      inputs: this.replayInputs,
      queueActions: this.replayQueueActions,
      checksums: this.replayChecksums.length ? this.replayChecksums : [this.computeChecksum()],
      finalChecksum: this.computeChecksum(),
    });
  }

  private replayInitialSnapshot: FightSnapshot | null = null;

  replay(data: FightReplay, validateChecksums = true): void {
    if (data.version !== FIGHTING_VERSION) throw new Error(`不支持的格斗回放版本: ${data.version}`);
    if (data.checksums.length !== data.inputs.length + 1) throw new Error('格斗回放校验和数量不匹配');
    if (data.inputs.some(input => input && (!Number.isInteger(input.frame) || input.frame < 0))) {
      throw new Error('格斗回放输入帧号无效');
    }
    if (!Array.isArray(data.queueActions)) throw new Error('格斗回放缺少缓冲动作记录');
    let previousQueueInput = 0;
    for (const queued of data.queueActions) {
      if (!Number.isInteger(queued.beforeInput) || queued.beforeInput < previousQueueInput
        || queued.beforeInput > data.inputs.length || !FIGHT_BUTTONS.includes(queued.button)
        || typeof queued.held !== 'boolean') {
        throw new Error('格斗回放缓冲动作无效');
      }
      previousQueueInput = queued.beforeInput;
    }
    this.restoreSnapshot(data.initialSnapshot);
    if (validateChecksums && this.computeChecksum() !== data.checksums[0]) throw new Error('格斗回放初始校验失败');
    let queueIndex = 0;
    const applyQueuedActions = (inputIndex: number): void => {
      while (queueIndex < data.queueActions.length && data.queueActions[queueIndex]!.beforeInput === inputIndex) {
        const queued = data.queueActions[queueIndex++]!;
        this.buffer.push(queued.button, queued.held, this.engine.state.frame);
      }
    };
    for (let i = 0; i < data.inputs.length; i++) {
      applyQueuedActions(i);
      this.step(data.inputs[i] ?? null);
      if (validateChecksums && this.computeChecksum() !== data.checksums[i + 1]) {
        throw novemberError(`格斗回放校验失败: 输入 ${i + 1}`, 'fighting-replay-checksum-mismatch');
      }
    }
    applyQueuedActions(data.inputs.length);
    if (validateChecksums && this.computeChecksum() !== data.finalChecksum) throw new Error('格斗回放最终校验失败');
  }

  computeChecksum(): number {
    return fightChecksum(this.payload());
  }

  private entity(id: string): Entity {
    const entity = this.engine.state.entities.get(id);
    if (!entity) throw new Error(`格斗实体不存在: ${id}`);
    return entity;
  }

  private payload(): FightSnapshotPayload {
    return {
      engine: this.engine.createSnapshot(),
      state: structuredClone(this.state),
      buffer: this.buffer.snapshot(),
      config: structuredClone(this.config),
      roundStart: this.roundStart ? structuredClone(this.roundStart) : null,
    };
  }

  private restorePayload(payload: FightSnapshotPayload): void {
    this.config = structuredClone(payload.config);
    this.buffer.restore(payload.buffer);
    this.engine.restoreSnapshot(payload.engine);
    this.state = structuredClone(payload.state);
    this.roundStart = payload.roundStart ? structuredClone(payload.roundStart) : null;
  }

  private advanceTransition(): void {
    this.state.transitionFrames--;
    if (this.state.transitionFrames > 0) return;
    this.state.round++;
    this.state.roundFrame = 0;
    this.state.phase = 'fighting';
    this.state.transitionFrames = 0;
    this.roundStart = this.payload();
  }

  private beginNextRound(): void {
    if (!this.roundStart) throw new Error('缺少回合初始快照');
    const scores = structuredClone(this.state.scores);
    const history = structuredClone(this.state.history);
    const matchWinnerId = this.state.matchWinnerId;
    this.restorePayload(this.roundStart);
    this.state.scores = scores;
    this.state.history = history;
    this.state.matchWinnerId = matchWinnerId;
    this.state.phase = 'ready';
    this.state.transitionFrames = this.config.introFrames;
    if (this.config.introFrames === 0) this.advanceTransition();
  }

  private prepareInput(source: InputFrame): InputFrame {
    const next = cloneInput(source, this.engine.state.frame);
    for (const button of FIGHT_BUTTONS) {
      const state = next.buttons[button];
      if (state?.pressed) this.buffer.push(button, state.held, this.engine.state.frame);
      if (state) next.buttons[button] = { ...state, pressed: false, released: false };
    }
    const action = this.buffer.consume(this.engine.state.frame, candidate => this.canActivate(candidate));
    if (action) {
      const target = this.config.moveMap[action.button] ?? this.defaultMove(action.button);
      if (target) this.engine.queueFightMove(this.playerId, target);
      next.buttons[action.button] = { pressed: true, released: false, held: action.held, heldFrames: 1 };
    }
    return next;
  }

  canActivate(button: FightButton): boolean {
    const entity = this.player;
    if (!entity.active || !entity.combat || entity.combat.hp <= 0) return false;
    const target = this.config.moveMap[button] ?? this.defaultMove(button);
    if (!target) return false;
    const combat = entity.combat;
    const current = entity.anim.current;
    const attackFrames = this.config.attackFrameCounts[current];
    const locked = combat.hitstunFrames > 0
      || combat.hitstopFrames > 0
      || combat.guardStunFrames > 0
      || combat.knockdown
      || combat.statusEffects.some(effect => effect.type === 'freeze' || effect.type === 'stun');
    const context: CancelContext = {
      frameIndex: entity.anim.frameIndex,
      cancelWindow: entity.anim.cancelWindow,
      // W-118：exactOptionalPropertyTypes 下不写 undefined 值，缺省即缺键。
      ...(entity.anim.lastAttackResult !== undefined ? { lastAttackResult: entity.anim.lastAttackResult } : {}),
      meter: combat.meter,
    };
    const hasCancel = this.config.cancelRules.some(rule => canCancelMove(rule, current, target, context));
    if (hasCancel) return true;
    if (locked) return false;
    if (attackFrames !== undefined) return entity.anim.frameIndex >= attackFrames - 1;
    return current === 'idle'
      || current === 'walk'
      || current === 'run'
      || current === 'jump-rise'
      || current === 'jump-fall'
      || current.startsWith('jump-')
      || current === 'getup';
  }

  private defaultMove(button: FightButton): string | undefined {
    if (button === 'attack') return 'attack-light-1';
    if (button === 'heavy') return 'attack-heavy';
    return undefined;
  }

  private checkRoundEnd(): void {
    const playerHp = this.player.combat?.hp ?? 0;
    const opponentHp = this.opponent.combat?.hp ?? 0;
    let winnerId: string | null = null;
    let reason: FightEndReason = 'draw';
    if (playerHp <= 0 || opponentHp <= 0) {
      reason = 'ko';
      winnerId = playerHp === opponentHp ? null : playerHp > 0 ? this.playerId : this.opponentId;
    } else if (this.state.roundFrame >= this.config.roundFrames) {
      reason = 'timeout';
      const playerRatio = playerHp / (this.player.combat?.maxHp || 1);
      const opponentRatio = opponentHp / (this.opponent.combat?.maxHp || 1);
      winnerId = playerRatio === opponentRatio ? null : playerRatio > opponentRatio ? this.playerId : this.opponentId;
    } else {
      return;
    }
    if (winnerId) {
      const score = this.state.scores.find(item => item.entityId === winnerId)!;
      score.wins++;
    }
    this.state.history.push({
      round: this.state.round,
      winnerId,
      loserId: winnerId ? winnerId === this.playerId ? this.opponentId : this.playerId : null,
      reason,
      frames: this.state.roundFrame,
    });
    this.state.phase = 'round-over';
    this.state.transitionFrames = this.config.roundResetFrames;
    if ((winnerId && this.winsFor(winnerId) >= this.winsToWin) || this.state.round >= this.config.bestOf) {
      this.state.phase = 'match-over';
      this.state.matchWinnerId = winnerId;
      this.state.transitionFrames = 0;
    }
  }

  private record(input: InputFrame): void {
    if (!this.recording) return;
    this.replayInputs.push(structuredClone(input));
    this.replayChecksums.push(this.computeChecksum());
  }
}
