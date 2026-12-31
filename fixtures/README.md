# fixtures/ · 只读快照区

> **本目录是只读的。** 任何文件不得修改、重命名、删除或「顺手升级」；内容更新仅允许用户/大王令另裁。

---

## 一、现有内容

- **`frost-dash/`** — 阶段四 AI 冷读写出的**唯一成功样例**（21 文件，124,341 字节），阶段五共同实跑标尺。
  - **来源**：`G:\MildWinter\archive\2026-12-18-stage4-hygiene\temp\W164-cold-read-r2.tar.gz` 内 `W164-cold-read-r2/games/frost-dash/`（归档 tar sha256 `dc36d9251d017466fb69ba3fbe594045313aa389442d0bd71d0e0fd3c596e2b3`）
  - **依据**：W-166 独立审计**通过**（小浣熊，2026-12-17）——R-2 三方逐字节一致（`evidence/r2-a.png` 与 `r2-b.png` sha256 均 `ec51179fea9fc3bf6a00b41839de842ff959aa6bcad81cccb3c991cc2d1cf880`）、`verify --full` EXIT 0
  - **入仓工单**：W-168（阶段五 S5-1a，施工 Loomy／审计小玉）

## 二、只读规则

1. **不修改** `frost-dash/` 任何文件（玩法/源码/测试/图片/日志），**不删** evidence；
2. **不计入活跃统计**：`fixtures/` 被门禁**显式排除**——`vitest.config.ts` exclude（W-168，保证门禁 3）＋ `scripts/verify.mjs` 门禁 4 收录正则（`findDeterminismTests`）/门禁 5 扫描面真断言（W-168 排除＋W-174 加固，`node scripts/verify.mjs --gate5-selftest` 可复现）；本目录**不是** `games/*` 活跃池成员；
   > 订正（W-174·W-168 O-2）：本行原文把 `findDeterminismTests()`（门禁 4）的收录正则误写为「门禁 3 收录正则」——按实订正；门禁 3 实际由 `vitest.config.ts` 的 exclude 保证。
3. **不改编**：不重命名、不迁移、不抽象成通用模板；
4. **更新禁止**：除非用户/大王令另裁，本目录内容一经入仓不再变更。

## 三、为什么放这里

阶段五（AI 实玩）需要一份**稳定的共同实跑对象**作标尺：所有 W-171/W-172 等基准、实测都打同一份不可变样本，结果才可比。把唯一成功样本原样「钉」进仓，游戏池（`games/*`）保持只装活跃开发的游戏——两不相扰。
