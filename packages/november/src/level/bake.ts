/** 关卡烘焙管线：Tiled JSON -> 静态数据 */

import type { LevelConfig, StaticCollider, Platform, Trigger, SpawnPoint, ParallaxLayer, DepthLayerConfig } from '../types';

/** Tiled JSON 结构（简化） */
export interface TiledMap {
  width: number;
  height: number;
  tilewidth: number;
  tileheight: number;
  layers: TiledLayer[];
  properties: Record<string, any>;
}

export interface TiledLayer {
  name: string;
  type: 'tilelayer' | 'objectgroup' | 'imagelayer';
  visible: boolean;
  opacity: number;
  x: number;
  y: number;
  width: number;
  height: number;
  data?: number[];           // tilelayer: GID 数组
  objects?: TiledObject[];   // objectgroup: 对象数组
  image?: string;            // imagelayer
  parallaxx?: number;
  parallaxy?: number;
  zIndex?: number;
  properties?: Record<string, any>;
}

export interface TiledObject {
  id: number;
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  visible: boolean;
  properties: Record<string, any>;
  polygon?: { x: number; y: number }[]; // 多边形碰撞
  polyline?: { x: number; y: number }[]; // 路径点
}

/** 烘焙主入口 */
export function bakeLevel(tiled: TiledMap): LevelConfig {
  const tileW = tiled.tilewidth;
  const tileH = tiled.tileheight;
  const worldW = tiled.width * tileW;
  const worldH = tiled.height * tileH;
  
  // 解析各层
  const staticColliders = parseCollisionLayer(tiled);
  const platforms = parsePlatformLayer(tiled);
  const triggers = parseTriggerLayer(tiled);
  const spawnPoints = parseSpawnLayer(tiled);
  const parallaxLayers = parseParallaxLayers(tiled);
  const depthLayers = parseDepthLayers(tiled);
  
  // 相机边界
  const cameraBounds = { min: { x: 0, y: 0 }, max: { x: worldW, y: worldH } };
  const ambientSound = tiled.properties.ambientSound;

  return {
    id: 0, // 由调用方分配
    name: tiled.properties.name || 'Unnamed Level',
    width: worldW,
    height: worldH,
    gravity: { x: 0, y: tiled.properties.gravity || 1500 },
    spawnPoints,
    staticColliders,
    platforms,
    triggers,
    parallaxLayers,
    depthLayers,
    cameraBounds,
    cameraLerp: tiled.properties.cameraLerp || 0.1,
    cameraDepthLerp: tiled.properties.cameraDepthLerp || 0.05,
    music: tiled.properties.music || 'bgm-main',
    // W-118：不写 undefined 值（验收 7 要求递归任意深度无 undefined），缺省即缺键
    ...(ambientSound !== undefined ? { ambientSound } : {}),
  };
}

/** 解析碰撞层（TileLayer -> 静态碰撞体） */
function parseCollisionLayer(tiled: TiledMap): StaticCollider[] {
  const colliders: StaticCollider[] = [];
  
  for (const layer of tiled.layers) {
    if (layer.type !== 'tilelayer' || !layer.visible) continue;
    if (!layer.name.startsWith('collision') && !layer.name.startsWith('ground')) continue;
    
    const tileW = tiled.tilewidth;
    const tileH = tiled.tileheight;
    const data = layer.data || [];
    const cols = layer.width;
    const rows = layer.height;
    
    // 合并相邻同类型 tile 为大矩形（贪心合并）
    const visited = new Array(data.length).fill(false);
    
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const idx = y * cols + x;
        const gid = data[idx] ?? 0;
        if (gid === 0 || visited[idx]) continue;

        // 向右扩展
        let w = 1;
        while (x + w < cols) {
          const nIdx = y * cols + (x + w);
          if ((data[nIdx] ?? 0) !== gid || visited[nIdx]) break;
          w++;
        }

        // 向下扩展
        let h = 1;
        let canExpand = true;
        while (y + h < rows && canExpand) {
          for (let wx = 0; wx < w; wx++) {
            const nIdx = (y + h) * cols + (x + wx);
            if ((data[nIdx] ?? 0) !== gid || visited[nIdx]) { canExpand = false; break; }
          }
          if (canExpand) h++;
        }

        // 标记已访问
        for (let dy = 0; dy < h; dy++) {
          for (let dx = 0; dx < w; dx++) {
            visited[(y + dy) * cols + (x + dx)] = true;
          }
        }
        
        // 创建碰撞体
        const props = getTileProperties(gid, layer);
        colliders.push({
          id: `coll_${colliders.length}`,
          aabb: {
            min: { x: layer.x + x * tileW, y: layer.y + y * tileH },
            max: { x: layer.x + (x + w) * tileW, y: layer.y + (y + h) * tileH },
          },
          friction: props.friction ?? 0.8,
          restitution: props.restitution ?? 0,
          oneWay: props.oneWay ?? false,
          oneWayDir: props.oneWayDir ?? 'up',
          surfaceType: props.surfaceType ?? 'ground',
          conveyorVel: props.conveyorVel,
        });
      }
    }
  }
  
  return colliders;
}

/** 解析平台层（ObjectLayer -> 移动平台） */
function parsePlatformLayer(tiled: TiledMap): Platform[] {
  const platforms: Platform[] = [];
  
  for (const layer of tiled.layers) {
    if (layer.type !== 'objectgroup' || layer.name !== 'platforms') continue;
    
    for (const obj of layer.objects || []) {
      if (obj.type !== 'platform') continue;
      
      const path = obj.polyline 
        ? obj.polyline.map(p => ({ x: obj.x + p.x, y: obj.y + p.y }))
        : [{ x: 0, y: 0 }, { x: obj.width, y: 0 }];
      
      const syncGroup = obj.properties.syncGroup;
      platforms.push({
        id: `platform_${obj.id}`,
        aabb: { min: { x: obj.x, y: obj.y }, max: { x: obj.x + obj.width, y: obj.y + obj.height } },
        path,
        speed: obj.properties.speed || 50,
        loop: obj.properties.loop ?? true,
        waitTime: obj.properties.waitTime || 1,
        // W-118：不写 undefined 值（验收 7 要求递归任意深度无 undefined），缺省即缺键
        ...(syncGroup !== undefined ? { syncGroup } : {}),
      });
    }
  }
  return platforms;
}

/** 解析触发器层 */
function parseTriggerLayer(tiled: TiledMap): Trigger[] {
  const triggers: Trigger[] = [];
  
  for (const layer of tiled.layers) {
    if (layer.type !== 'objectgroup' || layer.name !== 'triggers') continue;
    
    for (const obj of layer.objects || []) {
      triggers.push({
        id: `trigger_${obj.id}`,
        aabb: { min: { x: obj.x, y: obj.y }, max: { x: obj.x + obj.width, y: obj.y + obj.height } },
        type: obj.properties.type || 'once',
        condition: parseTriggerCondition(obj.properties),
        actions: parseTriggerActions(obj.properties),
        cooldown: obj.properties.cooldown || 0,
      });
    }
  }
  return triggers;
}

function parseTriggerCondition(props: Record<string, any>): any {
  const type = props.conditionType || 'enter';
  switch (type) {
    case 'enter': return { type: 'enter', tags: props.tags?.split(',') || ['player'] };
    case 'leave': return { type: 'leave', tags: props.tags?.split(',') || ['player'] };
    case 'press': return { type: 'press', button: props.button };
    case 'flag': return { type: 'flag', flag: props.flag, value: props.value === 'true' };
    default: return { type: 'enter', tags: ['player'] };
  }
}

function parseTriggerActions(props: Record<string, any>): any[] {
  const actionsStr = props.actions || '';
  return actionsStr.split(';').map((a: string) => {
    const [type, ...args] = a.split(':');
    switch (type?.trim()) {
      case 'spawn': return { type: 'spawn', spawnPointId: args[0] ?? '' };
      case 'despawn': return { type: 'despawn', entityId: args[0] ?? '' };
      case 'flag': return { type: 'flag', flag: args[0] ?? '', value: args[1] === 'true' };
      case 'music': return { type: 'play-music', track: args[0] ?? '' };
      case 'shake': return { type: 'camera-shake', intensity: parseFloat(args[0] ?? '0'), duration: parseInt(args[1] ?? '0') };
      case 'dialogue': return { type: 'dialogue', id: args[0] ?? '' };
      default: return { type: 'custom', data: a };
    }
  });
}

/** 解析生成点层 */
function parseSpawnLayer(tiled: TiledMap): SpawnPoint[] {
  const spawns: SpawnPoint[] = [];
  
  for (const layer of tiled.layers) {
    if (layer.type !== 'objectgroup' || layer.name !== 'spawns') continue;
    
    for (const obj of layer.objects || []) {
      const enemyId = obj.properties.enemyId;
      const itemId = obj.properties.itemId;
      const conditions = obj.properties.conditions ? JSON.parse(obj.properties.conditions) : undefined;
      spawns.push({
        id: `spawn_${obj.id}`,
        pos: { x: obj.x, y: obj.y },
        type: (obj.type || 'enemy') as 'player' | 'enemy' | 'item' | 'checkpoint',
        // W-118：不写 undefined 值（验收 7 要求递归任意深度无 undefined），缺省即缺键
        ...(enemyId !== undefined ? { enemyId } : {}),
        ...(itemId !== undefined ? { itemId } : {}),
        ...(conditions !== undefined ? { conditions } : {}),
      });
    }
  }
  return spawns;
}

/** 解析视差背景层 */
function parseParallaxLayers(tiled: TiledMap): ParallaxLayer[] {
  const layers: ParallaxLayer[] = [];
  
  for (const layer of tiled.layers) {
    if (layer.type !== 'imagelayer' || !layer.visible || !layer.image) continue;
    
    layers.push({
      image: layer.image,
      speed: layer.parallaxx ?? 0.2,
      offset: { x: layer.x, y: layer.y },
      repeat: true,
      zIndex: layer.zIndex ?? -100,
    });
  }
  
  return layers;
}

function getTileProperties(gid: number, layer: any): any {
  // 简化：实际需要从 tileset 获取
  return layer.properties?.tileProps?.[gid] || {};
}

/** 解析深度层配置（ImageLayer + 自定义属性） */
function parseDepthLayers(tiled: TiledMap): DepthLayerConfig[] {
  const layers: DepthLayerConfig[] = [];
  
  for (const layer of tiled.layers) {
    if (layer.type !== 'imagelayer' || !layer.visible || !layer.image) continue;
    
    // 检查是否标记为深度层
    const isDepthLayer = layer.properties?.depthLayer === true;
    if (!isDepthLayer) continue;
    
    const depth = layer.properties?.depth ?? 0;
    const parallax = layer.parallaxx ?? layer.properties?.parallax ?? 0.2;
    const tags = layer.properties?.tags?.split(',').map((t: string) => t.trim());

    layers.push({
      depth,
      parallax,
      offset: { x: layer.x, y: layer.y },
      // W-118：不写 undefined 值（验收 7 要求递归任意深度无 undefined），缺省即缺键
      ...(tags !== undefined ? { tags } : {}),
      enabled: layer.visible,
    });
  }
  
  // 按 depth 排序（小到大：背景 -> 前景）
  layers.sort((a, b) => a.depth - b.depth);
  
  return layers;
}

/** 导出烘焙脚本入口（供 scripts/bake-levels.ts 调用） */
export async function bakeAllLevels(inputDir: string, outputFile: string): Promise<void> {
  const fs = await import('fs');
  const path = await import('path');
  
  const files = fs.readdirSync(inputDir).filter(f => f.endsWith('.json'));
  const levels = [];
  
  for (let i = 0; i < files.length; i++) {
    const content = fs.readFileSync(path.join(inputDir, files[i]!), 'utf-8');
    const tiled = JSON.parse(content);
    const level = bakeLevel(tiled);
    level.id = i + 1;
    levels.push(level);
  }
  
  const output = `// 自动生成 - 请勿手动修改
// 运行: npm run bake:levels
import type { LevelConfig } from '../types';

export const LEVELS: LevelConfig[] = ${JSON.stringify(levels, null, 2)} as const;

export function getLevel(id: number) {
  return LEVELS.find(l => l.id === id);
}

export function getLevelsByTag(tag: string) {
  return LEVELS.filter(l => l.name.includes(tag));
}
`;
  
  fs.writeFileSync(outputFile, output);
  console.log(`✅ 烘焙完成: ${levels.length} 个关卡 -> ${outputFile}`);
}