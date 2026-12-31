# 光照 · 可选预设（可运行代码与实测锚：2D 像素风 / January 3D 低模）

> 读者：想用最低成本起手一个「能跑、能加灯、能复算」的小场景的 AI 或开发者。
> 定位：**可选预设，只抬下限、不锁死上限**——不是 ENSO 或引擎的强制造型。
> 2D 预设沿用阶段十 W-202 预算；3D 预设沿用阶段十一 W-209 冻结预算，两者不混尺。
> 任务路由见 `docs/光照-入口-AI与开发者.md`，讲解版见 `docs/光照-预设-quickstart.md`。

## 一、两个预设

| 预设 | 载体 | 画布 | 场景（全部程序化绘制） | 默认灯（预设灯） |
|---|---|---|---|---|
| **2D 像素风** `pixel-2d` | December 等距（`render(ctx, state)` 真渲染器） | 256×144（低分辨率、有限调色盘） | 8×8 等距小房间：4 根墙柱 + 玩家 + 1 个敌人；纯色块、无贴图 | 左上冷月光：`ambient=[0.7,0.74,0.85]`、`dir=(-1,-1)`、`color=[0.8,0.9,1]`、`intensity=0.8` |
| **3D 低模** `lowpoly-3d` | January `GameEngine` + `WebGL3DRenderer`（真实 3D，非 December 等距示意） | 320×180（W-209 冻结画布） | W-212「晶庭 3D」低模场景：5 碰撞体 + 13 可见实体，全部 `box` 原语 | 右上暖傍晚光：`ambient=[0.35,0.38,0.48]`、`dir=(0.3,1,0.4)`、`color=[1,0.95,0.8]`、`intensity=0.9` |

`lowpoly-3d` 的 `render.mjs` 直接创建 January 运行时与渲染器（场景源码取栈内测试夹具 `packages/january/tests/crystal-court-scene.ts`），**不依赖任何 `games/` 包**、不调用外部样例 CLI，也不把样例 CLI 冒充预设升级。默认 `seed=556534289`、`frame=60`；可用 `--seed` / `--frame` 复算其他同场景帧。

预设灯都经公开 `directionFrom` 归一化、`prepareLighting`（2D）或 `prepareLighting3D`（3D）量化后传入契约；无光路径不传 `lighting`（`lighting=null`，整段跳过）。

## 二、命令（仓库根目录执行）

```bash
NODE="/c/Program Files/nodejs/node.exe"   # 系统 node v24.22.1；PowerShell 写法：& 'C:\Program Files\nodejs\node.exe'
"$NODE" -v

# 2D 像素风：带预设灯 / 无光（回到基线）
"$NODE" samples/lighting-presets/pixel-2d/render.mjs --out TEST/light-presets/pixel-2d.png
"$NODE" samples/lighting-presets/pixel-2d/render.mjs --out TEST/light-presets/pixel-2d-before.png --no-light

# 3D 低模：带预设灯 / 无光（默认 seed=556534289、frame=60）
"$NODE" samples/lighting-presets/lowpoly-3d/render.mjs --out TEST/light-presets/lowpoly-3d.png
"$NODE" samples/lighting-presets/lowpoly-3d/render.mjs --out TEST/light-presets/lowpoly-3d-before.png --no-light

# 自定义一盏灯（同形 --light key=value，可重复；3D 的 dir 必须给 x,y,z）
"$NODE" samples/lighting-presets/lowpoly-3d/render.mjs --out TEST/light-presets/lowpoly-3d-custom.png \
  --light ambient=0.6,0.6,0.7 --light dir=1,1,2 --light color=1,0.95,0.8 --light intensity=1
```

PowerShell 等价写法（把 `"$NODE"` 换成 `& $N`）：

```powershell
$N = 'C:\Program Files\nodejs\node.exe'
& $N samples/lighting-presets/pixel-2d/render.mjs --out TEST/light-presets/pixel-2d.png
& $N samples/lighting-presets/lowpoly-3d/render.mjs --out TEST/light-presets/lowpoly-3d.png
```

`--out` 相对当前工作目录解析，**请写到 `TEST/` 下**。3D 只走 G1 已批系统 **Edge 159.0.4402.78 + SwiftShader**；未批版本停报，按新工单更新基线，不改用 D3D11、不复制或分发 Edge。临时 bundle/profile 在系统临时目录（`os.tmpdir()`）新建，命令结束（含失败）自动重试清理、不写入仓库目录。

## 三、实测锚与预算

### 3.1 2D 像素风（W-202 预算，不变）

| 状态 | PNG 字节 | 像素颜色数 | sha256 |
|---|---|---|---|
| 无光（`--no-light`） | 2040 | 16 | `08f3db32947adbd34858876f08cba314874d9d188737de51d497787a79fd1e35` |
| 预设灯 | 4659 | 277 | `feea35574cfa8d099b29c001f4988cdc0f1bbc0107cdf39831b447284f78f0bc` |

画布 256×144；PNG ≤8 KiB、无光 ≤32 色、加光 ≤512 色、新增依赖 0。量化结果：`ambient=[179,189,217]`、`dirX=-46341`、`dirY=-46341`、`scale=[163,184,204]`。

### 3.2 January 3D 低模（W-209 冻结预算）

| 状态 | RGBA FNV-1a 64 | PNG 字节 | 像素颜色数 | sha256 |
|---|---|---|---|---|
| 无光（`--no-light`） | `839f0329e9e2c1dd` | 2656 | 122 | `dfa644441b9106210a5579a5f99f64131d52825562a2ecb7d0da8e9c0c245bb1` |
| 预设灯 | `24d5505e94a2d304` | 2617 | 106 | `524ca8d98ec8c0e3db01d0ce7f8cc8e19766ce8bc86855b47c34a98d0a3e58c6` |

- 画布固定 320×180；`draws=18` ≤40；`triangles=216` ≤1,000；`materialColors=3` ≤16；外部贴图 0；`glError=0`。
- 3D 预算速查：draws ≤40、 triangles ≤1,000、0 外部素材。
- PNG ≤32 KiB；同参双跑逐字节一致；新增依赖 0；外部素材 0。
- 3D 的「材质色 ≤16」不是「最终像素颜色数 ≤16」；不得把 2D 的 8 KiB／像素色数预算误套到 January。
- 量化结果：`ambient=[0.35,0.38,0.48]`、`direction≈[0.268328,0.894427,0.357771]`、`color=[0.9,0.855,0.72]`。完整浮点值由 CLI 打印。
- 以上锚与 W-212 已审晶庭样例逐字节一致；预设自己的默认帧、开关和自定义灯路径由 `scripts/tests/w208-presets.test.mjs` 与 `scripts/tests/w213-docs.test.mjs` 自动检查。

## 四、素材出生证明与来源合规

两个预设**不包含任何入库素材文件**：2D 画面由 December 公开能力程序化绘制；3D 画面由 January `box` 原语与 W-212 晶庭场景程序化生成。没有外部图片、AI 生图、第三方素材或字体，因此不触发 `docs/素材来源合规.md` 的 `.meta.json` 边车要求。

如果加入图片素材：按 `docs/素材来源合规.md` 在同目录补 `<素材文件>.meta.json`，并用 `node scripts/validate-assets.mjs <文件或目录>` 校验通过后再入库。

## 五、怎么改成你的

1. 复制对应预设的 `render.mjs`；2D 改 `createLevel()`，3D 改 January 关卡/实体或换自己的 `RenderFrame`。
2. 改 `WIDTH`/`HEIGHT` 与默认 seed/frame；3D 改尺寸后按 January 渲染器既有行为重建画布。
3. 改预设灯或继续用 `--light`；3D 方向必须先经 `directionFrom(x,y,z)` 归一化，且 `ambient<1` 才看得见方向明暗。
4. 接自己的画布/游戏：2D 参考 `docs/光照-第一束光.md` §5.1；3D 参考 `docs/光照-3D-最小表现协议.md` §一与 `docs/光照-样例-晶庭3D-20261222.md` §2.1。
5. 用 `--no-light` 对照基线、同参双跑比 sha256；3D 同时核 draws/triangles/materialColors/glError。

## 六、下一步

- 2D 机制与 API：`docs/光照-第一束光.md`。
- 3D 契约、默认/边界/失败原文：`docs/光照-3D-最小表现协议.md`。
- 3D 真实样机与 W-212 证据：`docs/光照-样例-晶庭3D-20261222.md`。
- 任务路由与全部文档地图：`docs/光照-入口-AI与开发者.md`。
- 讲解版 quickstart：`docs/光照-预设-quickstart.md`。
