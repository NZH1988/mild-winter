import { describe, expect, it } from 'vitest';
import { JANUARY_CAMPAIGN_ENGINE_VERSION, decodeCampaignSnapshot, encodeCampaignSnapshot, type CampaignSnapshot } from '../src/index';
import { saveValueCodec } from '@mildwinter/shared/persistence';

/**
 * W-120（验收 11 · persistence 类测试按 DI 签名改写，**改写不删除**）。
 *
 * 【改写点 1 · 签名】旧仓 `encodeCampaignSnapshot(snapshot)` 单参调用；
 * 新仓按工单 §七·3 做法③改成依赖注入（与 November 的 `NovemberCampaignCodec` 同款），
 * 编码器由宿主注入 —— 这里注入**标准 codec**（`@mildwinter/shared/persistence` 的 saveValueCodec）。
 *
 * 【改写点 2 · undefined 键的契约变了】
 * 旧 shared 的 `encodeSaveValue` 把 `undefined` 编成 `{type:'undefined'}`（**保留**）；
 * 新 shared 的 `saveValueCodec` 对 `undefined` **直接拒绝**（W-108 起的契约：拒绝假成功）。
 * 所以旧用例里「`optional` 键被保留」那条断言，在新契约下必须改写：
 *   - 往返用例的载荷改成**有值**的 metadata（断言「往返一致 + 键在」仍然成立）；
 *   - 另加一条用例，把「undefined 键」改成断言 **codec 拒绝**（新契约的正向断言）。
 * 断言对象没有消失，只是**断言的方向**从「保留 undefined」翻成「拒绝 undefined」。
 */
describe('January 战役存档快照', () => {
  it('通过统一编解码往返并拒绝错误引擎版本', () => {
    const snapshot = {
      version: JANUARY_CAMPAIGN_ENGINE_VERSION,
      state: { frame: 42 },
      metadata: { optional: 'kept' },
    } as unknown as CampaignSnapshot;
    const restored = decodeCampaignSnapshot(
      encodeCampaignSnapshot(snapshot, saveValueCodec),
      saveValueCodec,
    ) as CampaignSnapshot & { metadata: { optional: string } };
    expect(restored).toEqual(snapshot);
    expect('optional' in restored.metadata).toBe(true);
    expect(() => encodeCampaignSnapshot({ ...snapshot, version: '0.4.0' }, saveValueCodec)).toThrow();
  });

  it('新 codec 契约：快照里的 undefined 值被拒绝（不静默省略成假成功）', () => {
    const snapshot = {
      version: JANUARY_CAMPAIGN_ENGINE_VERSION,
      state: { frame: 42 },
      metadata: { optional: undefined },
    } as unknown as CampaignSnapshot;
    expect(() => encodeCampaignSnapshot(snapshot, saveValueCodec)).toThrow();
  });
});
