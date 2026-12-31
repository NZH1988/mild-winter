import { describe, expect, it } from 'vitest';
import { NOVEMBER_CAMPAIGN_ENGINE_VERSION, decodeCampaignSnapshot, encodeCampaignSnapshot } from '../index';
import type { CampaignSnapshot } from '../index';
import { saveValueCodec } from '@mildwinter/shared/persistence';

/**
 * W-132（工单 §三·五 · persistence 类测试按 DI 签名改写，**改写不删除**）。
 *
 * 【改写点 1 · 签名】旧仓 `encodeCampaignSnapshot(snapshot)` 单参调用；
 * 新仓按 W-118 §七·3 做法③改成依赖注入（与 January 的 `JanuaryCampaignCodec` 同款），
 * 编码器由宿主注入 —— 这里注入**标准 codec**（`@mildwinter/shared/persistence` 的 saveValueCodec）。
 * 单参调用在新签名下必然 TS2554，这是授权范围内的必然失配，不是回归。
 *
 * 【改写点 2 · undefined 键的契约变了（方向翻转）】
 * 旧 shared 的 `encodeSaveValue` 把 `undefined` 编成 `{type:'undefined'}`（**保留**）；
 * 新 shared 的 `saveValueCodec` 对 `undefined` **直接拒绝**（W-108 起的契约：拒绝假成功）。
 * 所以「undefined 键被保留」那类断言在新契约下**不再成立** —— 本文件据此：
 *   - 旧用例「保留嵌套 Set 并拒绝错误引擎版本」：断言对象**没有消失**
 *     （嵌套 Set 往返保留 + 错误引擎版本必须抛错，两者在新契约下仍然成立），
 *     只把「单参调用」改成「注入 codec」；
 *   - 另加一条用例，把「undefined 键」翻成断言 **codec 拒绝 undefined**（新契约的正向断言）。
 *
 * 【为什么必须写清楚「为什么变」】契约变了，断言就该跟着变 ——
 * 但不写清楚，下一个人会以为这条断言本来就该这么写。
 */
describe('November 战役存档快照', () => {
  it('保留嵌套 Set 并拒绝错误引擎版本', () => {
    const snapshot = {
      version: NOVEMBER_CAMPAIGN_ENGINE_VERSION,
      entities: [{ anim: { eventsFired: new Set(['landed']), hitTargets: new Set(['enemy']) } }],
    } as unknown as CampaignSnapshot;
    const restored = decodeCampaignSnapshot(
      encodeCampaignSnapshot(snapshot, saveValueCodec),
      saveValueCodec,
    ) as CampaignSnapshot & { entities: Array<{ anim: { eventsFired: Set<string>; hitTargets: Set<string> } }> };
    expect(restored).toEqual(snapshot);
    expect(restored.entities[0]!.anim.eventsFired).toBeInstanceOf(Set);
    expect(restored.entities[0]!.anim.hitTargets.has('enemy')).toBe(true);
    expect(() => encodeCampaignSnapshot({ ...snapshot, version: '0.7.0' }, saveValueCodec)).toThrow();
  });

  it('新 codec 契约：快照里的 undefined 值被拒绝（不静默省略成假成功）', () => {
    const snapshot = {
      version: NOVEMBER_CAMPAIGN_ENGINE_VERSION,
      entities: [{ anim: { eventsFired: new Set(['landed']), hitTargets: undefined } }],
    } as unknown as CampaignSnapshot;
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).toThrow();
  });
});
