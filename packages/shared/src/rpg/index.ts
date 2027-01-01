export const RPG_VERSION = '1.0.0';

export type RpgWeaponFactory<TWeapon extends object> = (weapon: Partial<TWeapon>) => TWeapon;

export interface RpgCombatState {
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
}

function cloneFidelity<T>(value: T): T {
  return structuredClone(value);
}

function defaultWeaponFactory<TWeapon extends object>(weapon: Partial<TWeapon>): TWeapon {
  return cloneFidelity(weapon) as TWeapon;
}

export type EquipmentSlot = 'weapon' | 'armor' | 'accessory';
export type ItemSlot = EquipmentSlot | 'consumable';
export type RpgAttribute = 'strength' | 'agility' | 'vitality' | 'intelligence';

export interface RpgAttributes {
  strength: number;
  agility: number;
  vitality: number;
  intelligence: number;
}

export interface RpgBaseStats {
  maxHp: number;
  maxMp: number;
  attack: number;
  defense: number;
  moveSpeed: number;
}

export interface RpgStatModifiers {
  maxHp?: number;
  maxMp?: number;
  attack?: number;
  defense?: number;
  moveSpeed?: number;
  attributes?: Partial<RpgAttributes>;
}

export interface RpgGrowth extends Required<RpgBaseStats> {
  attributes: RpgAttributes;
  attributePoints: number;
}

export interface ItemDefinition<TWeapon extends object = Record<string, unknown>> extends RpgStatModifiers {
  id: string;
  name: string;
  slot: ItemSlot;
  price: number;
  maxStack: number;
  requiredLevel?: number;
  weapon?: TWeapon;
  consumable?: {
    hp?: number;
    mp?: number;
    xp?: number;
  };
}

export type ItemDefinitionOptions<TWeapon extends object = Record<string, unknown>> = Omit<ItemDefinition<TWeapon>, 'weapon'> & { weapon?: Partial<TWeapon> };

export interface ItemDrop {
  itemId: string;
  quantity: number;
}

export interface DeathReward {
  xp: number;
  currency: number;
  items?: ItemDrop[];
}

export interface RpgConfig<TWeapon extends object = Record<string, unknown>> {
  version: string;
  maxLevel: number;
  xpBase: number;
  xpGrowth: number;
  inventoryLimit: number;
  baseAttributes: RpgAttributes;
  perLevel: RpgGrowth;
  baseStats: RpgBaseStats;
  items: Record<string, ItemDefinition<TWeapon>>;
  rewards: Record<string, DeathReward>;
  startingCurrency: number;
  startingItems: Record<string, number>;
}

export interface RpgConfigOptions<TWeapon extends object = Record<string, unknown>> {
  maxLevel?: number;
  xpBase?: number;
  xpGrowth?: number;
  inventoryLimit?: number;
  baseAttributes?: Partial<RpgAttributes>;
  perLevel?: Partial<Omit<RpgGrowth, 'attributes'>> & { attributes?: Partial<RpgAttributes> };
  baseStats?: Partial<RpgBaseStats>;
  items?: Record<string, ItemDefinitionOptions<TWeapon>>;
  rewards?: Record<string, DeathReward>;
  startingCurrency?: number;
  startingItems?: Record<string, number>;
}

export interface InventoryStack {
  itemId: string;
  quantity: number;
}

export interface RpgState {
  version: string;
  level: number;
  xp: number;
  attributePoints: number;
  currency: number;
  attributes: RpgAttributes;
  inventory: InventoryStack[];
  equipment: Record<EquipmentSlot, string | null>;
  handledDeaths: string[];
}

export interface RpgSnapshot<TWeapon extends object = Record<string, unknown>> {
  version: string;
  config: RpgConfig<TWeapon>;
  state: RpgState;
}

export interface RpgResult {
  accepted: boolean;
  reason?: string;
}

export interface XpGainResult extends RpgResult {
  levelsGained: number;
}

export interface DeathRewardResult extends RpgResult {
  xp: number;
  currency: number;
  items: Record<string, number>;
}

export interface RpgProfileAccess<TWeapon extends object = Record<string, unknown>> {
  readonly config: RpgConfig<TWeapon>;
  readonly state: RpgState;
  readonly xpToNext: number;
  readonly derivedStats: RpgBaseStats;
  gainXp(amount: number): XpGainResult;
  spendAttribute(attribute: RpgAttribute): RpgResult;
  addItem(itemId: string, quantity?: number): RpgResult;
  removeItem(itemId: string, quantity?: number): RpgResult;
  buyItem(itemId: string, quantity?: number): RpgResult;
  sellItem(itemId: string, quantity?: number): RpgResult;
  equipItem(itemId: string): RpgResult;
  unequipItem(slot: EquipmentSlot): RpgResult;
  useItem(itemId: string): RpgResult;
  claimDeathReward(entityId: string, reward?: DeathReward): DeathRewardResult;
  createSnapshot(): RpgSnapshot<TWeapon>;
}

export type RpgOperation =
  | { type: 'gain-xp'; amount: number }
  | { type: 'grant-item'; itemId: string; quantity: number }
  | { type: 'remove-item'; itemId: string; quantity: number }
  | { type: 'buy'; itemId: string; quantity: number }
  | { type: 'sell'; itemId: string; quantity: number }
  | { type: 'equip'; itemId: string }
  | { type: 'unequip'; slot: EquipmentSlot }
  | { type: 'use'; itemId: string }
  | { type: 'spend-attribute'; attribute: RpgAttribute }
  | { type: 'death-reward'; entityId: string; reward?: DeathReward };

export const EQUIPMENT_SLOTS: readonly EquipmentSlot[] = ['weapon', 'armor', 'accessory'];
export const RPG_ATTRIBUTES: readonly RpgAttribute[] = ['strength', 'agility', 'vitality', 'intelligence'];

function finite(value: unknown, fallback: number, label: string, min = 0): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) throw new Error(`RPG ${label} 无效`);
  return value;
}

function integer(value: unknown, fallback: number, label: string, min = 0): number {
  const result = finite(value, fallback, label, min);
  if (!Number.isSafeInteger(result)) throw new Error(`RPG ${label} 必须是安全整数`);
  return result;
}

function normalizeAttributes(value: Partial<RpgAttributes> | undefined, fallback: RpgAttributes, signed = false): RpgAttributes {
  const result = { ...fallback };
  for (const key of RPG_ATTRIBUTES) {
    const raw = value?.[key];
    if (raw === undefined) continue;
    if (signed) result[key] = integer(raw, fallback[key], `属性 ${key}`, Number.MIN_SAFE_INTEGER);
    else result[key] = integer(raw, fallback[key], `属性 ${key}`);
  }
  return result;
}

function normalizeModifiers(value: RpgStatModifiers | undefined): RpgStatModifiers {
  if (!value) return {};
  const result: RpgStatModifiers = {};
  for (const key of ['maxHp', 'maxMp', 'attack', 'defense', 'moveSpeed'] as const) {
    if (value[key] !== undefined) result[key] = finite(value[key], 0, `修正 ${key}`, Number.NEGATIVE_INFINITY);
  }
  if (value.attributes) result.attributes = normalizeAttributes(value.attributes, { strength: 0, agility: 0, vitality: 0, intelligence: 0 }, true);
  return result;
}

function normalizeItem<TWeapon extends object>(key: string, value: ItemDefinitionOptions<TWeapon>, maxLevel: number, weaponFactory: RpgWeaponFactory<TWeapon>): ItemDefinition<TWeapon> {
  if (!value || typeof value !== 'object' || value.id !== key) throw new Error(`RPG 物品 ID 与配置键不一致: ${key}`);
  if (typeof value.name !== 'string' || value.name.length === 0) throw new Error(`RPG 物品缺少名称: ${key}`);
  if (!['weapon', 'armor', 'accessory', 'consumable'].includes(value.slot)) throw new Error(`RPG 物品槽位无效: ${key}`);
  const maxStack = integer(value.maxStack, value.slot === 'consumable' ? 99 : 1, `物品堆叠 ${key}`, 1);
  const requiredLevel = integer(value.requiredLevel, 1, `物品等级 ${key}`, 1);
  if (requiredLevel > maxLevel) throw new Error(`RPG 物品等级超过上限: ${key}`);
  const item: ItemDefinition<TWeapon> = {
    ...normalizeModifiers(value),
    id: key,
    name: value.name,
    slot: value.slot,
    price: integer(value.price, 0, `物品价格 ${key}`),
    maxStack,
    requiredLevel,
  };
  if (value.weapon) {
    if (item.slot !== 'weapon') throw new Error(`RPG 非武器物品不能定义枪械: ${key}`);
    item.weapon = weaponFactory(value.weapon);
  }
  if (value.consumable) {
    if (item.slot !== 'consumable') throw new Error(`RPG 非消耗品不能定义使用效果: ${key}`);
    const hp = integer(value.consumable.hp, 0, `治疗量 ${key}`);
    const mp = integer(value.consumable.mp, 0, `回蓝量 ${key}`);
    const xp = integer(value.consumable.xp, 0, `经验奖励 ${key}`);
    if (hp + mp + xp <= 0) throw new Error(`RPG 消耗品没有使用效果: ${key}`);
    item.consumable = { hp, mp, xp };
  }
  return item;
}

function normalizeReward<TWeapon extends object>(key: string, value: DeathReward, items: Record<string, ItemDefinition<TWeapon>>): DeathReward {
  if (!value || typeof value !== 'object') throw new Error(`RPG 奖励无效: ${key}`);
  const reward: DeathReward = {
    xp: integer(value.xp, 0, `奖励经验 ${key}`),
    currency: integer(value.currency, 0, `奖励金币 ${key}`),
  };
  if (value.items) {
    if (!Array.isArray(value.items)) throw new Error(`RPG 掉落列表无效: ${key}`);
    reward.items = value.items.map(drop => {
      if (!drop || !items[drop.itemId]) throw new Error(`RPG 掉落物品不存在: ${key}/${drop?.itemId}`);
      return { itemId: drop.itemId, quantity: integer(drop.quantity, 1, `掉落数量 ${key}`, 1) };
    });
  }
  return reward;
}

export function resolveRpgConfig<TWeapon extends object = Record<string, unknown>>(options: RpgConfigOptions<TWeapon> = {}, weaponFactory: RpgWeaponFactory<TWeapon> = defaultWeaponFactory): RpgConfig<TWeapon> {
  const maxLevel = integer(options.maxLevel, 50, '等级上限', 1);
  const xpBase = integer(options.xpBase, 100, '经验基数', 1);
  const xpGrowth = finite(options.xpGrowth, 1.35, '经验曲线', 1);
  const inventoryLimit = integer(options.inventoryLimit, 32, '背包容量', 1);
  const baseAttributes = normalizeAttributes(options.baseAttributes, { strength: 0, agility: 0, vitality: 0, intelligence: 0 });
  const perLevel: RpgGrowth = {
    maxHp: finite(options.perLevel?.maxHp, 0, '每级生命成长'),
    maxMp: finite(options.perLevel?.maxMp, 0, '每级魔力成长'),
    attack: finite(options.perLevel?.attack, 0, '每级攻击成长'),
    defense: finite(options.perLevel?.defense, 0, '每级防御成长'),
    moveSpeed: finite(options.perLevel?.moveSpeed, 0, '每级移动成长'),
    attributes: normalizeAttributes(options.perLevel?.attributes, { strength: 1, agility: 1, vitality: 1, intelligence: 1 }),
    attributePoints: integer(options.perLevel?.attributePoints, 3, '每级属性点'),
  };
  const baseStats: RpgBaseStats = {
    maxHp: finite(options.baseStats?.maxHp, 100, '基础生命'),
    maxMp: finite(options.baseStats?.maxMp, 100, '基础魔力'),
    attack: finite(options.baseStats?.attack, 0, '基础攻击'),
    defense: finite(options.baseStats?.defense, 0, '基础防御'),
    moveSpeed: finite(options.baseStats?.moveSpeed, 1, '基础移动倍率', 0.01),
  };
  const items: Record<string, ItemDefinition<TWeapon>> = {};
  for (const key of Object.keys(options.items ?? {}).sort()) items[key] = normalizeItem(key, options.items![key]!, maxLevel, weaponFactory);
  const rewards: Record<string, DeathReward> = {};
  for (const key of Object.keys(options.rewards ?? {}).sort()) rewards[key] = normalizeReward(key, options.rewards![key]!, items);
  const startingItems: Record<string, number> = {};
  for (const key of Object.keys(options.startingItems ?? {}).sort()) {
    if (!items[key]) throw new Error(`RPG 初始物品不存在: ${key}`);
    startingItems[key] = integer(options.startingItems![key], 1, `初始数量 ${key}`, 1);
  }
  if (!Number.isFinite(xpBase * xpGrowth ** (maxLevel - 1))) throw new Error('RPG 经验曲线溢出');
  return {
    version: RPG_VERSION,
    maxLevel,
    xpBase,
    xpGrowth,
    inventoryLimit,
    baseAttributes,
    perLevel,
    baseStats,
    items,
    rewards,
    startingCurrency: integer(options.startingCurrency, 0, '初始金币'),
    startingItems,
  };
}

export function xpForLevel<TWeapon extends object>(config: RpgConfig<TWeapon>, level: number): number {
  return Math.floor(config.xpBase * config.xpGrowth ** (level - 1));
}

function createInitialState<TWeapon extends object>(config: RpgConfig<TWeapon>): RpgState {
  return {
    version: RPG_VERSION,
    level: 1,
    xp: 0,
    attributePoints: 0,
    currency: config.startingCurrency,
    attributes: { ...config.baseAttributes },
    inventory: Object.entries(config.startingItems).map(([itemId, quantity]) => ({ itemId, quantity })),
    equipment: { weapon: null, armor: null, accessory: null },
    handledDeaths: [],
  };
}

function validInteger(value: unknown, min = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

export function validateRpgState<TWeapon extends object>(state: RpgState, config: RpgConfig<TWeapon>): void {
  if (!state || state.version !== RPG_VERSION) throw new Error('Invalid RPG state');
  if (!validInteger(state.level, 1) || state.level > config.maxLevel) throw new Error('RPG level is invalid');
  if (!validInteger(state.xp) || !validInteger(state.attributePoints) || !validInteger(state.currency)) throw new Error('RPG progression values are invalid');
  if (state.level < config.maxLevel && state.xp >= xpForLevel(config, state.level)) throw new Error('RPG experience is inconsistent');
  if (state.level === config.maxLevel && state.xp !== 0) throw new Error('RPG max-level experience is invalid');
  const levels = state.level - 1;
  const earnedPoints = levels * config.perLevel.attributePoints;
  if (!Number.isSafeInteger(earnedPoints) || state.attributePoints > earnedPoints) throw new Error('RPG attribute points are inconsistent');
  let spentPoints = 0;
  for (const key of RPG_ATTRIBUTES) {
    const automatic = config.baseAttributes[key] + config.perLevel.attributes[key] * levels;
    if (!Number.isSafeInteger(automatic) || !validInteger(state.attributes[key]) || state.attributes[key] < automatic) throw new Error(`RPG attribute growth is invalid: ${key}`);
    spentPoints += state.attributes[key] - automatic;
  }
  if (spentPoints !== earnedPoints - state.attributePoints) throw new Error('RPG attribute spending is inconsistent');
  if (!Array.isArray(state.inventory) || state.inventory.length > config.inventoryLimit) throw new Error('RPG inventory limit is invalid');
  const inventoryIds = new Set<string>();
  for (const stack of state.inventory) {
    const item = stack && config.items[stack.itemId];
    if (!item || inventoryIds.has(stack.itemId) || !validInteger(stack.quantity, 1) || stack.quantity > item.maxStack) throw new Error('RPG inventory stack is invalid');
    inventoryIds.add(stack.itemId);
  }
  if (!state.equipment || Object.keys(state.equipment).length !== EQUIPMENT_SLOTS.length) throw new Error('RPG equipment slots are invalid');
  for (const slot of EQUIPMENT_SLOTS) {
    const itemId = state.equipment[slot];
    if (itemId === null) continue;
    const item = itemId && config.items[itemId];
    if (!item || item.slot !== slot || !inventoryIds.has(itemId) || state.level < (item.requiredLevel ?? 1)) throw new Error(`RPG equipment is invalid: ${slot}`);
  }
  if (!Array.isArray(state.handledDeaths) || new Set(state.handledDeaths).size !== state.handledDeaths.length || state.handledDeaths.some(id => typeof id !== 'string' || id.length === 0 || id.length > 128)) throw new Error('RPG death ledger is invalid');
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export class RpgProfile<TWeapon extends object = Record<string, unknown>> {
  readonly config: RpgConfig<TWeapon>;
  state: RpgState;
  private readonly weaponFactory: RpgWeaponFactory<TWeapon>;

  constructor(config: RpgConfig<TWeapon> | RpgConfigOptions<TWeapon>, state?: RpgState, weaponFactory: RpgWeaponFactory<TWeapon> = defaultWeaponFactory) {
    this.weaponFactory = weaponFactory;
    const resolved = 'version' in config && config.version === RPG_VERSION;
    this.config = resolveRpgConfig(config, resolved ? defaultWeaponFactory : weaponFactory);
    this.state = state ? cloneFidelity(state) : createInitialState(this.config);
    validateRpgState(this.state, this.config);
  }

  static create<TWeapon extends object = Record<string, unknown>>(options: RpgConfigOptions<TWeapon> = {}, weaponFactory?: RpgWeaponFactory<TWeapon>): RpgProfile<TWeapon> {
    return new RpgProfile(options, undefined, weaponFactory);
  }

  static fromSnapshot<TWeapon extends object = Record<string, unknown>>(snapshot: RpgSnapshot<TWeapon>, weaponFactory?: RpgWeaponFactory<TWeapon>): RpgProfile<TWeapon> {
    if (!snapshot || snapshot.version !== RPG_VERSION || !snapshot.config || snapshot.config.version !== RPG_VERSION || !snapshot.state) throw new Error('Invalid RPG snapshot');
    return new RpgProfile(snapshot.config, snapshot.state, weaponFactory);
  }

  get xpToNext(): number {
    return this.state.level >= this.config.maxLevel ? 0 : xpForLevel(this.config, this.state.level);
  }

  get derivedStats(): RpgBaseStats {
    const attributes = { ...this.state.attributes };
    const modifiers: Required<RpgBaseStats> = { maxHp: 0, maxMp: 0, attack: 0, defense: 0, moveSpeed: 0 };
    for (const slot of EQUIPMENT_SLOTS) {
      const itemId = this.state.equipment[slot];
      const item = itemId ? this.config.items[itemId] : undefined;
      if (!item) continue;
      modifiers.maxHp += item.maxHp ?? 0;
      modifiers.maxMp += item.maxMp ?? 0;
      modifiers.attack += item.attack ?? 0;
      modifiers.defense += item.defense ?? 0;
      modifiers.moveSpeed += item.moveSpeed ?? 0;
      for (const key of RPG_ATTRIBUTES) attributes[key] += item.attributes?.[key] ?? 0;
    }
    for (const key of RPG_ATTRIBUTES) attributes[key] = Math.max(0, attributes[key]);
    const levels = this.state.level - 1;
    return {
      maxHp: round(Math.max(1, this.config.baseStats.maxHp + attributes.vitality * 8 + this.config.perLevel.maxHp * levels + modifiers.maxHp)),
      maxMp: round(Math.max(0, this.config.baseStats.maxMp + attributes.intelligence * 6 + this.config.perLevel.maxMp * levels + modifiers.maxMp)),
      attack: round(Math.max(0, this.config.baseStats.attack + attributes.strength * 2 + attributes.agility * 0.5 + (this.config.perLevel.attack ?? 0) * levels + modifiers.attack)),
      defense: round(Math.max(0, this.config.baseStats.defense + attributes.vitality + (this.config.perLevel.defense ?? 0) * levels + modifiers.defense)),
      moveSpeed: round(Math.max(0.1, this.config.baseStats.moveSpeed + attributes.agility * 0.01 + (this.config.perLevel.moveSpeed ?? 0) * levels + modifiers.moveSpeed)),
    };
  }

  gainXp(amount: number): XpGainResult {
    if (!validInteger(amount)) return { accepted: false, reason: '经验值无效', levelsGained: 0 };
    if (this.state.level >= this.config.maxLevel) return { accepted: true, levelsGained: 0 };
    if (!Number.isSafeInteger(this.state.xp + amount)) return { accepted: false, reason: '经验值溢出', levelsGained: 0 };
    const previous = cloneFidelity(this.state);
    this.state.xp += amount;
    let levelsGained = 0;
    while (this.state.level < this.config.maxLevel && this.state.xp >= this.xpToNext) {
      this.state.xp -= this.xpToNext;
      this.state.level++;
      levelsGained++;
      this.state.attributePoints += this.config.perLevel.attributePoints;
      for (const key of RPG_ATTRIBUTES) this.state.attributes[key] += this.config.perLevel.attributes[key];
    }
    if (this.state.level >= this.config.maxLevel) this.state.xp = 0;
    try {
      validateRpgState(this.state, this.config);
      return { accepted: true, levelsGained };
    } catch {
      Object.assign(this.state, previous);
      return { accepted: false, reason: '成长结果无效', levelsGained: 0 };
    }
  }

  spendAttribute(attribute: RpgAttribute): RpgResult {
    if (!RPG_ATTRIBUTES.includes(attribute)) return { accepted: false, reason: '属性无效' };
    if (this.state.attributePoints <= 0) return { accepted: false, reason: '属性点不足' };
    if (!Number.isSafeInteger(this.state.attributes[attribute] + 1)) return { accepted: false, reason: '属性值溢出' };
    this.state.attributePoints--;
    this.state.attributes[attribute]++;
    return { accepted: true };
  }

  private canAddItem(itemId: string, quantity: number): boolean {
    const item = this.config.items[itemId];
    if (!item || !validInteger(quantity, 1)) return false;
    const stack = this.state.inventory.find(entry => entry.itemId === itemId);
    if (!stack) return this.state.inventory.length < this.config.inventoryLimit && quantity <= item.maxStack;
    return stack.quantity + quantity <= item.maxStack;
  }

  addItem(itemId: string, quantity = 1): RpgResult {
    if (!this.canAddItem(itemId, quantity)) return { accepted: false, reason: '背包空间或数量无效' };
    const stack = this.state.inventory.find(entry => entry.itemId === itemId);
    if (stack) stack.quantity += quantity;
    else this.state.inventory.push({ itemId, quantity });
    this.state.inventory.sort((a, b) => a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
    return { accepted: true };
  }

  removeItem(itemId: string, quantity = 1): RpgResult {
    if (EQUIPMENT_SLOTS.some(slot => this.state.equipment[slot] === itemId)) return { accepted: false, reason: '已装备物品不能移除' };
    const stack = this.state.inventory.find(entry => entry.itemId === itemId);
    if (!stack || !validInteger(quantity, 1) || stack.quantity < quantity) return { accepted: false, reason: '物品数量不足' };
    stack.quantity -= quantity;
    if (stack.quantity === 0) this.state.inventory = this.state.inventory.filter(entry => entry.itemId !== itemId);
    return { accepted: true };
  }

  buyItem(itemId: string, quantity = 1): RpgResult {
    const item = this.config.items[itemId];
    if (!item || !validInteger(quantity, 1)) return { accepted: false, reason: '物品或数量无效' };
    const cost = item.price * quantity;
    if (!Number.isSafeInteger(cost) || this.state.currency < cost) return { accepted: false, reason: '金币不足' };
    if (!this.canAddItem(itemId, quantity)) return { accepted: false, reason: '背包空间不足' };
    this.state.currency -= cost;
    return this.addItem(itemId, quantity);
  }

  sellItem(itemId: string, quantity = 1): RpgResult {
    const item = this.config.items[itemId];
    if (!item || !validInteger(quantity, 1)) return { accepted: false, reason: '物品或数量无效' };
    if (EQUIPMENT_SLOTS.some(slot => this.state.equipment[slot] === itemId)) return { accepted: false, reason: '已装备物品不能出售' };
    const stack = this.state.inventory.find(entry => entry.itemId === itemId);
    if (!stack || stack.quantity < quantity) return { accepted: false, reason: '物品数量不足' };
    const income = item.price * quantity;
    if (!Number.isSafeInteger(income) || !Number.isSafeInteger(this.state.currency + income)) return { accepted: false, reason: '金币溢出' };
    this.removeItem(itemId, quantity);
    this.state.currency += income;
    return { accepted: true };
  }

  equipItem(itemId: string): RpgResult {
    const item = this.config.items[itemId];
    if (!item || item.slot === 'consumable') return { accepted: false, reason: '物品不可装备' };
    if (!this.state.inventory.some(stack => stack.itemId === itemId && stack.quantity > 0)) return { accepted: false, reason: '背包中没有该物品' };
    if (this.state.level < (item.requiredLevel ?? 1)) return { accepted: false, reason: '等级不足' };
    if (this.state.equipment[item.slot] === itemId) return { accepted: false, reason: '物品已装备' };
    this.state.equipment[item.slot] = itemId;
    return { accepted: true };
  }

  unequipItem(slot: EquipmentSlot): RpgResult {
    if (!EQUIPMENT_SLOTS.includes(slot) || this.state.equipment[slot] === null) return { accepted: false, reason: '槽位未装备物品' };
    this.state.equipment[slot] = null;
    return { accepted: true };
  }

  useItem(itemId: string, combat?: RpgCombatState): RpgResult {
    const item = this.config.items[itemId];
    if (!item || item.slot !== 'consumable' || !item.consumable) return { accepted: false, reason: '物品不可使用' };
    const effect = item.consumable;
    const hp = effect.hp ?? 0;
    const mp = effect.mp ?? 0;
    const xp = effect.xp ?? 0;
    if ((hp > 0 || mp > 0) && !combat) return { accepted: false, reason: '缺少战斗状态' };
    const hasEffect = (hp > 0 && !!combat && combat.hp < combat.maxHp)
      || (mp > 0 && !!combat && combat.mp < combat.maxMp)
      || (xp > 0 && this.state.level < this.config.maxLevel);
    if (!hasEffect) return { accepted: false, reason: '使用效果已无效' };
    const previous = cloneFidelity(this.state);
    const previousCombat = combat ? { ...combat } : undefined;
    const removed = this.removeItem(itemId, 1);
    if (!removed.accepted) return removed;
    if (combat && hp > 0) combat.hp = Math.min(combat.maxHp, combat.hp + hp);
    if (combat && mp > 0) combat.mp = Math.min(combat.maxMp, combat.mp + mp);
    if (xp > 0) {
      const gained = this.gainXp(xp);
      if (!gained.accepted) {
        Object.assign(this.state, previous);
        if (combat && previousCombat) Object.assign(combat, previousCombat);
        return gained;
      }
    }
    return { accepted: true };
  }

  claimDeathReward(entityId: string, reward?: DeathReward): DeathRewardResult {
    if (typeof entityId !== 'string' || entityId.length === 0 || entityId.length > 128) return { accepted: false, reason: '实体 ID 无效', xp: 0, currency: 0, items: {} };
    if (this.state.handledDeaths.includes(entityId)) return { accepted: false, reason: '死亡奖励已发放', xp: 0, currency: 0, items: {} };
    let normalized: DeathReward;
    try {
      normalized = normalizeReward('runtime', reward ?? { xp: 0, currency: 0 }, this.config.items);
    } catch {
      return { accepted: false, reason: '死亡奖励无效', xp: 0, currency: 0, items: {} };
    }
    if (!Number.isSafeInteger(this.state.currency + normalized.currency)) return { accepted: false, reason: '金币溢出', xp: 0, currency: 0, items: {} };
    if (normalized.xp > 0 && this.state.level < this.config.maxLevel && !Number.isSafeInteger(this.state.xp + normalized.xp)) return { accepted: false, reason: '经验值溢出', xp: 0, currency: 0, items: {} };
    const previous = cloneFidelity(this.state);
    this.state.handledDeaths.push(entityId);
    const xp = normalized.xp;
    const currency = normalized.currency;
    this.state.currency += currency;
    if (xp > 0) {
      const gained = this.gainXp(xp);
      if (!gained.accepted) {
        Object.assign(this.state, previous);
        // 修法 A（exactOptionalPropertyTypes）：reason 缺席时省略键，不显式赋 undefined。
        // gainXp 的失败分支恒带 reason 字符串，故运行时取值与搬入前完全一致。
        return { accepted: false, ...(gained.reason !== undefined ? { reason: gained.reason } : {}), xp: 0, currency: 0, items: {} };
      }
    }
    const items: Record<string, number> = {};
    for (const drop of normalized.items ?? []) {
      if (this.addItem(drop.itemId, drop.quantity).accepted) items[drop.itemId] = (items[drop.itemId] ?? 0) + drop.quantity;
    }
    return { accepted: true, xp, currency, items };
  }

  createSnapshot(): RpgSnapshot<TWeapon> {
    return { version: RPG_VERSION, config: cloneFidelity(this.config), state: cloneFidelity(this.state) };
  }

  restoreSnapshot(snapshot: RpgSnapshot<TWeapon>): void {
    const restored = RpgProfile.fromSnapshot(snapshot, this.weaponFactory);
    this.state = restored.state;
  }
}
