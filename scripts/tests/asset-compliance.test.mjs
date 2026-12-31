/**
 * W-178 · 素材来源合规校验器测试（合法过、每类违规真实失败）
 *
 * 所有素材均为测试内临时生成的无害字节（1×1 PNG / 最小 WebP 头），
 * 不引入外部素材、不接 AI 图像生成工具链；临时目录跑完清理。
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_LIMITS,
  PROVENANCE_SCHEMA_VERSION,
  sha256Buffer,
  sidecarPathFor,
  validateAssetFile,
  validateDirectory,
  validateTargets,
} from '../lib/asset-compliance.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, '..', 'validate-assets.mjs');

// 1×1 透明 PNG（自产最小合法样本）
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
// 最小 RIFF/WEBP 头（仅格式魔数校验用；不含完整图像数据）
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
  Buffer.from([0x0e, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x01, 0x00, 0x01, 0x00]),
]);

const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'w178-assets-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

function baseMeta(relPath, bytes, overrides = {}) {
  return {
    schemaVersion: PROVENANCE_SCHEMA_VERSION,
    id: 'test-asset-01',
    file: relPath,
    sha256: sha256Buffer(bytes),
    createdAt: '2026-12-19',
    source: 'hand-made',
    license: 'CC0-1.0',
    commercialUse: true,
    reviewedBy: '小美 <xiaomei@work.local>',
    reviewedAt: '2026-12-19',
    reviewNotes: '已核对来源与许可，可商用',
    ...overrides,
  };
}

function writeAsset(dir, relPath, bytes) {
  const abs = join(dir, ...relPath.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
  return abs;
}

function writePair(dir, relPath, bytes = PNG_BYTES, overrides = {}) {
  const abs = writeAsset(dir, relPath, bytes);
  writeFileSync(sidecarPathFor(abs), JSON.stringify(baseMeta(relPath, bytes, overrides), null, 2));
  return abs;
}

function violationCodes(result) {
  return result.violations.map(violation => violation.code);
}

describe('W-178 素材来源合规校验器 · 合法资产通过', () => {
  it('合法 PNG（含合法边车）通过并返回可复算 sha256', () => {
    const dir = makeTempDir();
    const asset = writePair(dir, 'hero.png');
    const result = validateAssetFile(asset);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.sha256).toBe(sha256Buffer(PNG_BYTES));
    expect(result.sizeBytes).toBe(PNG_BYTES.length);
  });

  it('合法 WebP 通过；目录内 PNG+WebP 双格式各自边车均通过', () => {
    const dir = makeTempDir();
    writePair(dir, 'sprites/hero.png');
    writePair(dir, 'sprites/hero.webp', WEBP_BYTES);
    const report = validateDirectory(dir);
    expect(report.ok).toBe(true);
    expect(report.summary.assets).toBe(2);
    expect(report.summary.passed).toBe(2);
    expect(report.results.map(r => r.displayPath)).toEqual(['sprites/hero.png', 'sprites/hero.webp']);
  });

  it('ai-generated 合法（model/modelProvider/prompt/generatedAt 齐备）通过', () => {
    const dir = makeTempDir();
    const asset = writePair(dir, 'ai.png', PNG_BYTES, {
      source: 'ai-generated',
      model: 'some-model-v1',
      modelProvider: 'SomeProvider',
      prompt: 'a placeholder test tile',
      generatedAt: '2026-12-18',
      reviewedBy: '小甜 <xiaotian@work.local>',
    });
    expect(validateAssetFile(asset).ok).toBe(true);
  });

  it('licensed 合法（带 licenseUrl）通过', () => {
    const dir = makeTempDir();
    const asset = writePair(dir, 'licensed.png', PNG_BYTES, {
      source: 'licensed',
      licenseUrl: 'https://example.invalid/license',
      reviewedBy: '小月 <xiaoyue@work.local>',
    });
    expect(validateAssetFile(asset).ok).toBe(true);
  });
});

describe('W-178 素材来源合规校验器 · 每类违规真实失败', () => {
  it('缺出生证明（无 .meta.json）→ meta-not-found', () => {
    const dir = makeTempDir();
    const asset = writeAsset(dir, 'hero.png', PNG_BYTES);
    const result = validateAssetFile(asset);
    expect(result.ok).toBe(false);
    expect(violationCodes(result)).toContain('meta-not-found');
  });

  it('缺字段（license / id / schemaVersion）→ missing-field 且带字段名', () => {
    const dir = makeTempDir();
    const asset = writePair(dir, 'hero.png', PNG_BYTES, { license: undefined, id: undefined, schemaVersion: undefined });
    const result = validateAssetFile(asset);
    expect(result.ok).toBe(false);
    const missing = result.violations.filter(v => v.code === 'missing-field').map(v => v.field);
    expect(missing).toEqual(expect.arrayContaining(['license', 'id', 'schemaVersion']));
  });

  it('ai-generated 缺 model → missing-field(model)；licensed 缺 licenseUrl → missing-field(licenseUrl)', () => {
    const dir = makeTempDir();
    const aiAsset = writePair(dir, 'ai.png', PNG_BYTES, {
      source: 'ai-generated',
      model: undefined,
      modelProvider: 'SomeProvider',
      prompt: 'p',
      generatedAt: '2026-12-18',
    });
    const aiResult = validateAssetFile(aiAsset);
    expect(aiResult.ok).toBe(false);
    expect(aiResult.violations).toContainEqual(expect.objectContaining({ code: 'missing-field', field: 'model' }));

    const licensedAsset = writePair(dir, 'licensed.png', PNG_BYTES, { source: 'licensed' });
    const licensedResult = validateAssetFile(licensedAsset);
    expect(licensedResult.ok).toBe(false);
    expect(licensedResult.violations).toContainEqual(expect.objectContaining({ code: 'missing-field', field: 'licenseUrl' }));
  });

  it('sha256 不符 → sha256-mismatch（声明与实际都给出）', () => {
    const dir = makeTempDir();
    const asset = writePair(dir, 'hero.png', PNG_BYTES, { sha256: '0'.repeat(64) });
    const result = validateAssetFile(asset);
    expect(result.ok).toBe(false);
    const mismatch = result.violations.find(v => v.code === 'sha256-mismatch');
    expect(mismatch).toBeTruthy();
    expect(mismatch.message).toContain(sha256Buffer(PNG_BYTES));
  });

  it('commercialUse 未显式 → commercial-use-missing；false → commercial-use-not-allowed；非布尔 → invalid-field', () => {
    const dir = makeTempDir();
    const missing = validateAssetFile(writePair(dir, 'missing.png', PNG_BYTES, { commercialUse: undefined }));
    expect(missing.ok).toBe(false);
    expect(violationCodes(missing)).toContain('commercial-use-missing');

    const notAllowed = validateAssetFile(writePair(dir, 'false.png', PNG_BYTES, { commercialUse: false }));
    expect(notAllowed.ok).toBe(false);
    expect(violationCodes(notAllowed)).toContain('commercial-use-not-allowed');

    const wrongType = validateAssetFile(writePair(dir, 'string.png', PNG_BYTES, { commercialUse: 'true' }));
    expect(wrongType.ok).toBe(false);
    expect(wrongType.violations).toContainEqual(expect.objectContaining({ code: 'invalid-field', field: 'commercialUse' }));
  });

  it('reviewedBy 缺失/空 → missing-field；模型/占位值/自签 → reviewer-not-human', () => {
    const dir = makeTempDir();
    const missing = validateAssetFile(writePair(dir, 'missing.png', PNG_BYTES, { reviewedBy: undefined }));
    expect(missing.ok).toBe(false);
    expect(missing.violations).toContainEqual(expect.objectContaining({ code: 'missing-field', field: 'reviewedBy' }));

    const empty = validateAssetFile(writePair(dir, 'empty.png', PNG_BYTES, { reviewedBy: '   ' }));
    expect(empty.ok).toBe(false);
    expect(violationCodes(empty)).toContain('missing-field');

    const placeholder = validateAssetFile(writePair(dir, 'placeholder.png', PNG_BYTES, { reviewedBy: '模型' }));
    expect(placeholder.ok).toBe(false);
    expect(violationCodes(placeholder)).toContain('reviewer-not-human');

    const selfSigned = validateAssetFile(writePair(dir, 'self.png', PNG_BYTES, {
      source: 'ai-generated',
      model: 'some-model-v1',
      modelProvider: 'SomeProvider',
      prompt: 'p',
      generatedAt: '2026-12-18',
      reviewedBy: 'some-model-v1',
    }));
    expect(selfSigned.ok).toBe(false);
    expect(violationCodes(selfSigned)).toContain('reviewer-not-human');
  });

  it('reviewedAt 缺失/非法/早于 createdAt → missing-field / reviewed-at-invalid', () => {
    const dir = makeTempDir();
    const missing = validateAssetFile(writePair(dir, 'missing.png', PNG_BYTES, { reviewedAt: undefined }));
    expect(missing.violations).toContainEqual(expect.objectContaining({ code: 'missing-field', field: 'reviewedAt' }));

    const invalidDate = validateAssetFile(writePair(dir, 'invalid.png', PNG_BYTES, { reviewedAt: '2026-02-30' }));
    expect(violationCodes(invalidDate)).toContain('reviewed-at-invalid');

    const beforeCreated = validateAssetFile(writePair(dir, 'early.png', PNG_BYTES, {
      createdAt: '2026-12-19',
      reviewedAt: '2026-12-18',
    }));
    expect(violationCodes(beforeCreated)).toContain('reviewed-at-invalid');
  });

  it('reviewNotes 缺失/空 → review-notes-missing', () => {
    const dir = makeTempDir();
    const missing = validateAssetFile(writePair(dir, 'missing.png', PNG_BYTES, { reviewNotes: undefined }));
    expect(missing.ok).toBe(false);
    expect(violationCodes(missing)).toContain('review-notes-missing');

    const empty = validateAssetFile(writePair(dir, 'empty.png', PNG_BYTES, { reviewNotes: ' ' }));
    expect(violationCodes(empty)).toContain('review-notes-missing');
  });

  it('格式不在 PNG/WebP → format-not-allowed；扩展名与文件头不符 → format-magic-mismatch', () => {
    const dir = makeTempDir();
    const jpg = validateAssetFile(writePair(dir, 'hero.jpg', Buffer.from('not-a-real-jpg')));
    expect(jpg.ok).toBe(false);
    expect(violationCodes(jpg)).toContain('format-not-allowed');

    const fakePng = validateAssetFile(writePair(dir, 'fake.png', Buffer.from('plain text, not png')));
    expect(fakePng.ok).toBe(false);
    expect(violationCodes(fakePng)).toContain('format-magic-mismatch');

    const fakeWebp = validateAssetFile(writePair(dir, 'fake.webp', Buffer.from('plain text, not webp')));
    expect(fakeWebp.ok).toBe(false);
    expect(violationCodes(fakeWebp)).toContain('format-magic-mismatch');
  });

  it('单素材超预算未注记 → over-budget-single-unannotated；notes 注记后通过', () => {
    const dir = makeTempDir();
    const limits = { maxAssetBytes: 10, maxTotalBytes: 1024 * 1024 };
    const asset = writePair(dir, 'hero.png');
    const failed = validateAssetFile(asset, { limits });
    expect(failed.ok).toBe(false);
    expect(violationCodes(failed)).toContain('over-budget-single-unannotated');

    const annotated = validateAssetFile(writePair(dir, 'annotated.png', PNG_BYTES, { notes: '测试素材体积说明' }), { limits });
    expect(annotated.ok).toBe(true);
  });

  it('默认预算 512KB 真实生效：513KB 素材无 notes 失败、有 notes 通过', () => {
    const dir = makeTempDir();
    const large = Buffer.concat([PNG_BYTES, Buffer.alloc(DEFAULT_LIMITS.maxAssetBytes - PNG_BYTES.length + 1)]);
    expect(large.length).toBe(DEFAULT_LIMITS.maxAssetBytes + 1);
    const failed = validateAssetFile(writePair(dir, 'large.png', large));
    expect(failed.ok).toBe(false);
    expect(violationCodes(failed)).toContain('over-budget-single-unannotated');

    const annotated = validateAssetFile(writePair(dir, 'large-ok.png', large, { notes: '历史大图迁移，已复核' }));
    expect(annotated.ok).toBe(true);
  });

  it('总量超预算未注记 → over-budget-total-unannotated；每个边车都注记后通过', () => {
    const dir = makeTempDir();
    const limits = { maxAssetBytes: 1024 * 1024, maxTotalBytes: 60 };
    writePair(dir, 'a.png');
    writePair(dir, 'b.webp', WEBP_BYTES);
    const failed = validateDirectory(dir, { limits });
    expect(failed.ok).toBe(false);
    for (const result of failed.results) {
      expect(violationCodes(result)).toContain('over-budget-total-unannotated');
    }

    writePair(dir, 'a.png', PNG_BYTES, { notes: '总量超限说明' });
    writePair(dir, 'b.webp', WEBP_BYTES, { notes: '总量超限说明' });
    const passed = validateDirectory(dir, { limits });
    expect(passed.ok).toBe(true);
  });

  it('目录模式对 .tga/.heic/.psd 等非 PNG/WebP 判 format-not-allowed（B-1 回归），README.md 忽略', () => {
    const dir = makeTempDir();
    writePair(dir, 'hero.png');
    writeAsset(dir, 'hero.tga', Buffer.from('not-a-real-tga'));
    writeAsset(dir, 'art.heic', Buffer.from('not-a-real-heic'));
    writeAsset(dir, 'layer.psd', Buffer.from('not-a-real-psd'));
    writeFileSync(join(dir, 'README.md'), '# 素材说明\n');
    const report = validateDirectory(dir);
    expect(report.ok).toBe(false);
    const byPath = Object.fromEntries(report.results.map(result => [result.displayPath, result]));
    expect(byPath['hero.png'].ok).toBe(true);
    for (const bad of ['hero.tga', 'art.heic', 'layer.psd']) {
      expect(byPath[bad].ok).toBe(false);
      expect(violationCodes(byPath[bad])).toContain('format-not-allowed');
    }
    expect(byPath['README.md']).toBeUndefined();
  });

  it('隐藏素材旁路收窄：.hidden.png（无 meta）→ 红 meta-not-found（validateDirectory+CLI）', () => {
    const dir = makeTempDir();
    writeAsset(dir, '.hidden.png', PNG_BYTES);
    const report = validateDirectory(dir);
    expect(report.ok).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0].displayPath).toBe('.hidden.png');
    expect(violationCodes(report.results[0])).toContain('meta-not-found');

    const run = spawnSync(process.execPath, [CLI, dir], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('.hidden.png');
    expect(run.stdout).toContain('meta-not-found');
  });

  it('隐藏素材旁路收窄：.hidden.tga → 红 format-not-allowed（validateDirectory+CLI）', () => {
    const dir = makeTempDir();
    writeAsset(dir, '.hidden.tga', Buffer.from('not-a-real-tga'));
    const report = validateDirectory(dir);
    expect(report.ok).toBe(false);
    expect(report.results).toHaveLength(1);
    expect(report.results[0].displayPath).toBe('.hidden.tga');
    expect(violationCodes(report.results[0])).toContain('format-not-allowed');

    const run = spawnSync(process.execPath, [CLI, dir], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('.hidden.tga');
    expect(run.stdout).toContain('format-not-allowed');
  });

  it('已知元数据 dotfile：.gitkeep 被忽略 → 绿（validateDirectory+CLI）', () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, '.gitkeep'), '');
    const report = validateDirectory(dir);
    expect(report.ok).toBe(true);
    expect(report.summary.assets).toBe(0);
    expect(report.results).toEqual([]);

    const run = spawnSync(process.execPath, [CLI, dir], { encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('素材来源合规校验通过');
    expect(run.stdout).toContain('0 个素材');
  });

  it('文件不存在 → asset-not-found（目录里只有边车 / CLI 目标不存在）', () => {
    const dir = makeTempDir();
    const ghost = join(dir, 'ghost.png');
    writeFileSync(sidecarPathFor(ghost), JSON.stringify(baseMeta('ghost.png', PNG_BYTES)));
    const report = validateDirectory(dir);
    expect(report.ok).toBe(false);
    expect(violationCodes(report.results[0])).toContain('asset-not-found');

    const missingTarget = validateTargets([join(dir, 'missing.png')]);
    expect(missingTarget.ok).toBe(false);
    expect(violationCodes(missingTarget.results[0])).toContain('asset-not-found');
  });

  it('meta.file 与实际路径不符或含 .. → invalid-field(file)', () => {
    const dir = makeTempDir();
    const mismatch = validateAssetFile(writePair(dir, 'hero.png', PNG_BYTES, { file: 'other.png' }));
    expect(mismatch.ok).toBe(false);
    expect(mismatch.violations).toContainEqual(expect.objectContaining({ code: 'invalid-field', field: 'file' }));

    const escape = validateAssetFile(writePair(dir, 'escape.png', PNG_BYTES, { file: '../escape.png' }));
    expect(escape.ok).toBe(false);
    expect(escape.violations).toContainEqual(expect.objectContaining({ code: 'invalid-field', field: 'file' }));
  });

  it('source 非法 → invalid-field(source)；边车 JSON 损坏 → meta-parse-error', () => {
    const dir = makeTempDir();
    const badSource = validateAssetFile(writePair(dir, 'bad-source.png', PNG_BYTES, { source: 'scraped-from-web' }));
    expect(badSource.ok).toBe(false);
    expect(badSource.violations).toContainEqual(expect.objectContaining({ code: 'invalid-field', field: 'source' }));

    const asset = writeAsset(dir, 'broken.png', PNG_BYTES);
    writeFileSync(sidecarPathFor(asset), '{ not valid json');
    const broken = validateAssetFile(asset);
    expect(broken.ok).toBe(false);
    expect(violationCodes(broken)).toContain('meta-parse-error');
  });
});

describe('W-178 素材来源合规校验器 · CLI 入口与退出码', () => {
  it('合法目录 CLI 退出码 0，输出含可复算 sha256 与汇总', () => {
    const dir = makeTempDir();
    writePair(dir, 'hero.png');
    const run = spawnSync(process.execPath, [CLI, dir], { encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('✓ hero.png');
    expect(run.stdout).toContain(`sha256=${sha256Buffer(PNG_BYTES)}`);
    expect(run.stdout).toContain('素材来源合规校验通过');
  });

  it('违规目录 CLI 退出码 1 且 --json 报告含错误码', () => {
    const dir = makeTempDir();
    writePair(dir, 'hero.png', PNG_BYTES, { commercialUse: false });
    const run = spawnSync(process.execPath, [CLI, '--json', dir], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    const report = JSON.parse(run.stdout);
    expect(report.ok).toBe(false);
    expect(report.results[0].violations).toContainEqual(
      expect.objectContaining({ code: 'commercial-use-not-allowed' }),
    );
  });

  it('目录模式 CLI：含 .tga 目录 EXIT 1 且输出 format-not-allowed；合法 PNG+README 目录仍 EXIT 0（B-1 对照）', () => {
    const badDir = makeTempDir();
    writeAsset(badDir, 'hero.tga', Buffer.from('not-a-real-tga'));
    const badRun = spawnSync(process.execPath, [CLI, badDir], { encoding: 'utf8' });
    expect(badRun.status).toBe(1);
    expect(badRun.stdout).toContain('format-not-allowed');
    expect(badRun.stdout).not.toContain('素材来源合规校验通过');

    const goodDir = makeTempDir();
    writePair(goodDir, 'hero.png');
    writeFileSync(join(goodDir, 'README.md'), '# ok\n');
    const goodRun = spawnSync(process.execPath, [CLI, goodDir], { encoding: 'utf8' });
    expect(goodRun.status).toBe(0);
    expect(goodRun.stdout).toContain('素材来源合规校验通过');
    expect(goodRun.stdout).toContain('通过 1，失败 0');
  });

  it('文件不存在 CLI 退出码 1；缺参数/未知选项退出码 2', () => {
    const dir = makeTempDir();
    const missing = spawnSync(process.execPath, [CLI, join(dir, 'nope.png')], { encoding: 'utf8' });
    expect(missing.status).toBe(1);
    expect(missing.stdout).toContain('asset-not-found');

    const noArgs = spawnSync(process.execPath, [CLI], { encoding: 'utf8' });
    expect(noArgs.status).toBe(2);

    const badFlag = spawnSync(process.execPath, [CLI, '--wat', dir], { encoding: 'utf8' });
    expect(badFlag.status).toBe(2);
  });
});
