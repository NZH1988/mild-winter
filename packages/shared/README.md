# @mildwinter/shared · 共享工具层 / Shared Utilities Layer

- **版本 / Version**：`0.2.0`（其中 RPG 模块兼容版本 `RPG_VERSION = '1.0.0'`）
- **依赖 / Dependencies**：无内部运行时依赖（纯工具层，不依赖任何引擎或协议层）
- **定位 / Role**：为协议层、运行时、三个物理引擎与 Sleet 规则内核提供统一、无状态、确定性的基础工具。**只能通过 `package.json` `exports` 声明的 13 个子路径导入**，不要深引 `src/` 内部文件。

## 中文说明

### 13 个受控子路径与公开导出

| 子路径 | 运行时导出值（已核对源码入口） | 用途说明 |
|---|---|---|
| `@mildwinter/shared/prng` | `createRandom` | 受管随机源：mulberry32 位流 + Lemire 无偏整数映射，seed 限 `[0, 2^32-1]` 整数；返回 `next()` / `nextInt(min, max)` 等接口 |
| `@mildwinter/shared/time` | `createGameClock` | 逻辑时间工厂（替代墙钟 `Date.now`） |
| `@mildwinter/shared/canonicalize` | `canonicalize`、`stableStringify`、`checksumOf`、`computeReplayIntegrity`、`verifyReplayIntegrity`、`attachReplayIntegrity`、`attachReplayIntegrityOptOut`、`computeCampaignIntegrity`、`verifyCampaignIntegrity`、`attachCampaignIntegrity`、`stripCampaignIntegrity`、`campaignIntegrityPayload`、`replayIntegrityPayload`、`createCampaignEnvelope`、`ReplayIntegrityShapeError`、`ReplayIntegrityMismatchError`、`REPLAY_INTEGRITY_*`、`CAMPAIGN_INTEGRITY_*` | 规范化稳定序列化、哈希校验和与回放/存档信封完整性字段（FNV-1a 格式标识 `shared-canonicalize-fnv1a`） |
| `@mildwinter/shared/sha256` | `sha256Hex`、`sha256Bytes` | 浏览器 / Node 同构的纯 TypeScript SHA-256（FIPS 180-4）；零 `node:*`、零 `Buffer`、零第三方依赖；`string` 按 UTF-8、`Uint8Array` 按原始字节 |
| `@mildwinter/shared/errors` | `SHARED_ERROR_CODES`、`SHARED_ERROR_CODE_LIST`、`ENGINE_SPECIFIC_ERROR_CODES`、`ENSO_NAMESPACED_ERROR_CODES`、`LEGACY_ENGINE_ERROR_CODE_TO_SHARED`、`createCodedError`、`canonicalErrorCode`、`canonicalEngineErrorCode`、`annotateErrorWithCode`、`isCodedError`、`isSharedErrorCode`、`isSharedCodedError`、`errorCodeFamily` | 统一错误码表、错误归类与旧引擎错误码映射 |
| `@mildwinter/shared/renderer` | `directionFrom`、`prepareLighting`、`beginLightPass`、`checkLitSurface` | **2D 光照契约唯一实现**（December 与 November 的光照契约模块均重导出此处）；整数 Q16 定点量化、一盏环境光 + 一盏方向光，不写引擎真值 |
| `@mildwinter/shared/persistence` | `createPersistence`、`saveValueCodec`、`LocalStorageBackend`、`MemoryBackend` | 本地存档工厂与值编解码（支持注入内存后端或浏览器 `localStorage` 后端） |
| `@mildwinter/shared/rpg` | `RPG_VERSION`、`RPG_ATTRIBUTES`、`EQUIPMENT_SLOTS`、`RpgProfile`、`resolveRpgConfig`、`validateRpgState`、`xpForLevel` | RPG 属性/装备/经验成长类型与状态工具（`RPG_VERSION = '1.0.0'`） |
| `@mildwinter/shared/i18n` | `createI18n` | 最小多语言文本接口工厂（支持缺失键回调） |
| `@mildwinter/shared/audio` | `createAudio`、`WebAudioBackend`、`NullAudioBackend` | 音频后端接口与 WebAudio 实现、无声空实现（无音频设备/headless 环境可用 `NullAudioBackend`） |
| `@mildwinter/shared/pointer-input` | `PointerInputController` | 虚拟摇杆与动作按钮指针输入控制器（`VirtualStick`、`VirtualActionButton` 等类型） |
| `@mildwinter/shared/minimal-dom` | `loadImageElement` | 最小图片加载工厂，headless 测试可注入替代 DOM 图片实现 |
| `@mildwinter/shared/projection-guards` | `asArray`、`asRecord`、`readNumber`、`readString`、`readBoolean`、`readOptionalNumber`、`readOptionalString`、`remainingFrames` | 从 `unknown` 安全读取快照投影字段的守卫函数 |

### 最小示例（受管随机与规范化序列化）

```ts
import { createRandom } from '@mildwinter/shared/prng';
import { stableStringify } from '@mildwinter/shared/canonicalize';

const rng = createRandom(42);
console.log('dice:', rng.nextInt(1, 6));
console.log('canonical:', stableStringify({ b: 1, a: [2, 3] }));
```

### 浏览器 / Node 同构 SHA-256

`@mildwinter/shared/sha256` 提供同构纯 TypeScript SHA-256（FIPS 180-4），零 `node:*`、零 `Buffer`、零第三方依赖、纯函数：同一份源码在浏览器与 Node 下产出逐位相同的摘要，供回放/存档信封在不引 `node:crypto` 的前提下计算校验值。

- `sha256Hex(data: string | Uint8Array): string` —— 返回小写 64 位十六进制。`string` 按 UTF-8 编码（含代理对；孤立代理按规范替换为 U+FFFD），`Uint8Array` 按原始字节、不做转码。
- `sha256Bytes(data: string | Uint8Array): Uint8Array` —— 返回 32 字节原始摘要。

```ts
import { sha256Hex } from '@mildwinter/shared/sha256';

console.log(sha256Hex('abc'));
// 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
console.log(sha256Hex(new Uint8Array([1, 2, 3])).length);
// 64
```

### 测试

- 本包定向测试：`pnpm exec vitest run packages/shared/tests`

---

## English

`@mildwinter/shared` is the pure utility layer. Import **only** through the 13 `exports` subpaths:

- `./prng` — `createRandom(seed)` managed PRNG (`mulberry32` bits + unbiased Lemire `nextInt`), seed in `[0, 2^32-1]`.
- `./time` — `createGameClock` logical clock factory.
- `./canonicalize` — `canonicalize`, `stableStringify`, `checksumOf` and replay/campaign integrity helpers (`computeReplayIntegrity`, `verifyReplayIntegrity`, `createCampaignEnvelope`, etc.).
- `./sha256` — browser/Node-isomorphic pure-TypeScript SHA-256 (FIPS 180-4), zero `node:*`/`Buffer`/third-party dependencies: `sha256Hex(data: string | Uint8Array): string` (lowercase 64-char hex; UTF-8 for strings with lone surrogates replaced by U+FFFD, raw bytes for `Uint8Array`) and `sha256Bytes(...): Uint8Array` (32-byte digest).
- `./errors` — `SHARED_ERROR_CODES` table, `createCodedError`, `canonicalErrorCode`, `canonicalEngineErrorCode`, guards.
- `./renderer` — canonical 2D lighting contract (`directionFrom`, `prepareLighting`, `beginLightPass`, `checkLitSurface`); re-exported by December and November. Presentation-only.
- `./persistence` — `createPersistence`, `saveValueCodec`, `MemoryBackend`, `LocalStorageBackend`.
- `./rpg` — `RPG_VERSION` (`'1.0.0'`), `RpgProfile`, `resolveRpgConfig`, `validateRpgState`, `xpForLevel`, constants and types.
- `./i18n` — `createI18n` factory with missing-key handler.
- `./audio` — `createAudio`, `WebAudioBackend`, `NullAudioBackend`.
- `./pointer-input` — `PointerInputController` for virtual sticks/buttons.
- `./minimal-dom` — `loadImageElement` injectable image loader.
- `./projection-guards` — `asRecord`, `asArray`, `readNumber`, `readString`, `readBoolean` and optional readers for safe snapshot projection.

Run tests with `pnpm exec vitest run packages/shared/tests`.
