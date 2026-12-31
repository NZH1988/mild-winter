/**
 * 素材来源合规校验器（W-178 · S6-3）
 *
 * 依据：docs/素材来源合规.md、docs/素材技术规范.md、
 * D-036（reviewedBy 必须是真人签名＋日期＋复核意见进 .meta.json 的可验痕）。
 *
 * 定位：独立工具（不依赖引擎/ENSO/shared；无外部依赖）。
 * 约定：每个素材文件 `<name>.<ext>` 的同目录边车是 `<name>.<ext>.meta.json`。
 * 只接受 PNG/WebP 位图（与素材技术规范 v0.2 工程默认对齐；AVIF 暂缓入库）。
 * 不追溯旧仓 36 款素材——本校验器只约束新增素材。
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative } from 'node:path';

export const PROVENANCE_SCHEMA_VERSION = '1.0';
export const META_SUFFIX = '.meta.json';

export const ALLOWED_ASSET_EXTENSIONS = Object.freeze(['.png', '.webp']);
/**
 * 目录模式显式忽略清单（W-178 返修 B-1）：除此之外目录内所有非 `.meta.json` 文件都作为
 * 素材候选参与校验——非 PNG/WebP（含 .tga/.heic/.psd/.jxl/.dds/.exr/.hdr/.raw/.dng 等）
 * 一律报 format-not-allowed，不得静默跳过（目录是发布前/CI 主入口）。
 */
export const IGNORED_DIRECTORY_EXTENSIONS = Object.freeze(['.md', '.txt']);
export const IGNORED_DIRECTORY_BASENAMES = Object.freeze(['readme', 'license', 'licence']);
/**
 * 已知元数据 dotfile 显式名单（W-178 第二轮返修 B-1 残留）：只放行这些已知元数据文件；
 * 其余隐藏文件（如 `.hidden.png` / `.hidden.tga`）照常进入素材校验，不得整体放行。
 */
export const IGNORED_DOTFILES = Object.freeze([
  '.gitkeep', '.ds_store', '.thumbs.db', '.gitignore', '.gitattributes',
]);

function isIgnoredDirectoryFile(file) {
  const name = basename(file).toLowerCase();
  if (name.startsWith('.')) return IGNORED_DOTFILES.includes(name);
  if (IGNORED_DIRECTORY_BASENAMES.includes(name)) return true;
  return IGNORED_DIRECTORY_EXTENSIONS.includes(extname(name));
}

export const DEFAULT_LIMITS = Object.freeze({
  maxAssetBytes: 512 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
});

export const SOURCE_TYPES = Object.freeze([
  'ai-generated', 'hand-made', 'licensed', 'public-domain',
]);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const PLACEHOLDER_REVIEWER = /^(todo|tbd|unknown|n\/a|none|-+|—+|待定|未知|模型|自动|系统|ai|bot|model|assistant)$/i;
const NON_HUMAN_TOKEN = /(^|[^a-z0-9])(ai|bot|assistant|model|gpt|chatgpt|claude|deepseek|glm|llm|openai|anthropic|gemini|qwen|system|auto|automated)([^a-z0-9]|$)/i;
const NON_HUMAN_CJK = /模型|自动生成|系统生成|人工智能/;

export function sidecarPathFor(assetPath) {
  return `${assetPath}${META_SUFFIX}`;
}

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath));
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function reviewerIsHuman(meta, reviewedBy) {
  const reviewer = reviewedBy.trim();
  if (reviewer.length < 2) return false;
  if (PLACEHOLDER_REVIEWER.test(reviewer)) return false;
  if (NON_HUMAN_TOKEN.test(reviewer)) return false;
  if (NON_HUMAN_CJK.test(reviewer)) return false;
  for (const aiField of [meta.model, meta.modelProvider]) {
    if (isNonEmptyString(aiField) && reviewer.toLowerCase() === aiField.trim().toLowerCase()) return false;
  }
  return true;
}

function validateFormat(assetPath, bytes) {
  const ext = extname(assetPath).toLowerCase();
  if (!ALLOWED_ASSET_EXTENSIONS.includes(ext)) {
    return {
      code: 'format-not-allowed',
      message: `格式 ${ext || '(无扩展名)'} 不在允许范围（仅 PNG/WebP）`,
    };
  }
  if (ext === '.png') {
    if (bytes.length < PNG_MAGIC.length || !bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
      return { code: 'format-magic-mismatch', message: '扩展名为 .png 但文件头不是 PNG 魔数' };
    }
    return null;
  }
  const riff = bytes.length >= 12
    && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!riff) return { code: 'format-magic-mismatch', message: '扩展名为 .webp 但文件头不是 RIFF/WEBP' };
  return null;
}

function validateMetaFields(meta, context) {
  const { expectedFile, actualSha, sizeBytes, limits, totalBytes } = context;
  const violations = [];
  const add = (code, message, field) => {
    violations.push(field === undefined ? { code, message } : { code, message, field });
  };

  if (meta.schemaVersion === undefined) add('missing-field', '缺少字段 schemaVersion', 'schemaVersion');
  else if (meta.schemaVersion !== PROVENANCE_SCHEMA_VERSION) {
    add('schema-version-unsupported', `不支持的 schemaVersion：${String(meta.schemaVersion)}（当前 ${PROVENANCE_SCHEMA_VERSION}）`, 'schemaVersion');
  }

  if (!isNonEmptyString(meta.id)) add('missing-field', '缺少字段 id（或为空）', 'id');

  if (!isNonEmptyString(meta.file)) {
    add('missing-field', '缺少字段 file（或为空）', 'file');
  } else {
    const declared = meta.file.replace(/\\/g, '/');
    const unsafe = declared.startsWith('/') || /^[a-zA-Z]:\//.test(declared) || declared.split('/').includes('..');
    if (unsafe) add('invalid-field', `file 必须是相对路径且不含 ..：${meta.file}`, 'file');
    else if (declared !== expectedFile) {
      add('invalid-field', `file 与素材实际相对路径不符：声明 ${meta.file}，实际 ${expectedFile}`, 'file');
    }
  }

  if (!isNonEmptyString(meta.sha256)) {
    add('missing-field', '缺少字段 sha256（或为空）', 'sha256');
  } else if (!/^[0-9a-f]{64}$/.test(meta.sha256)) {
    add('invalid-field', 'sha256 必须是 64 位小写十六进制字符串', 'sha256');
  } else if (meta.sha256 !== actualSha) {
    add('sha256-mismatch', `sha256 不符：声明 ${meta.sha256}，实际 ${actualSha}`, 'sha256');
  }

  if (!isNonEmptyString(meta.createdAt)) add('missing-field', '缺少字段 createdAt（或为空）', 'createdAt');
  else if (!isValidDate(meta.createdAt)) add('invalid-field', `createdAt 不是合法日期（YYYY-MM-DD）：${meta.createdAt}`, 'createdAt');

  if (!isNonEmptyString(meta.source)) add('missing-field', '缺少字段 source（或为空）', 'source');
  else if (!SOURCE_TYPES.includes(meta.source)) {
    add('invalid-field', `source 不在允许集合（${SOURCE_TYPES.join(' | ')}）：${meta.source}`, 'source');
  }

  if (!isNonEmptyString(meta.license)) add('missing-field', '缺少字段 license（或为空）', 'license');

  if (!Object.prototype.hasOwnProperty.call(meta, 'commercialUse')) {
    add('commercial-use-missing', 'commercialUse 必须显式声明（不得默认 true）', 'commercialUse');
  } else if (typeof meta.commercialUse !== 'boolean') {
    add('invalid-field', 'commercialUse 必须是布尔值', 'commercialUse');
  } else if (meta.commercialUse !== true) {
    add('commercial-use-not-allowed', 'commercialUse 为 false：未获商用许可，不得入库', 'commercialUse');
  }

  if (meta.source === 'ai-generated') {
    for (const field of ['model', 'modelProvider', 'prompt']) {
      if (!isNonEmptyString(meta[field])) add('missing-field', `source=ai-generated 时缺少字段 ${field}（或为空）`, field);
    }
    if (!isNonEmptyString(meta.generatedAt)) add('missing-field', 'source=ai-generated 时缺少字段 generatedAt（或为空）', 'generatedAt');
    else if (!isValidDate(meta.generatedAt)) add('invalid-field', `generatedAt 不是合法日期（YYYY-MM-DD）：${meta.generatedAt}`, 'generatedAt');
  }
  if (meta.source === 'licensed' && !isNonEmptyString(meta.licenseUrl)) {
    add('missing-field', 'source=licensed 时缺少字段 licenseUrl（或为空）', 'licenseUrl');
  }
  if (meta.licenseUrl !== undefined && !isNonEmptyString(meta.licenseUrl)) {
    add('invalid-field', 'licenseUrl 必须是非空字符串', 'licenseUrl');
  }
  if (meta.attribution !== undefined && typeof meta.attribution !== 'string') {
    add('invalid-field', 'attribution 必须是字符串', 'attribution');
  }
  if (meta.notes !== undefined && typeof meta.notes !== 'string') {
    add('invalid-field', 'notes 必须是字符串', 'notes');
  }

  if (!isNonEmptyString(meta.reviewedBy)) {
    add('missing-field', '缺少字段 reviewedBy（真人签名，不得留空）', 'reviewedBy');
  } else if (!reviewerIsHuman(meta, meta.reviewedBy)) {
    add('reviewer-not-human', `reviewedBy 必须是真人签名（不得为模型/占位值/与 model 相同）：${meta.reviewedBy}`, 'reviewedBy');
  }

  if (!isNonEmptyString(meta.reviewedAt)) {
    add('missing-field', '缺少字段 reviewedAt（复核日期）', 'reviewedAt');
  } else if (!isValidDate(meta.reviewedAt)) {
    add('reviewed-at-invalid', `reviewedAt 不是合法日期（YYYY-MM-DD）：${meta.reviewedAt}`, 'reviewedAt');
  } else if (isNonEmptyString(meta.createdAt) && isValidDate(meta.createdAt) && meta.reviewedAt < meta.createdAt) {
    add('reviewed-at-invalid', `reviewedAt（${meta.reviewedAt}）早于 createdAt（${meta.createdAt}）`, 'reviewedAt');
  }

  if (!isNonEmptyString(meta.reviewNotes) || meta.reviewNotes.trim().length < 2) {
    add('review-notes-missing', '缺少复核意见 reviewNotes（非空，至少 2 字符）', 'reviewNotes');
  }

  if (typeof sizeBytes === 'number' && sizeBytes > limits.maxAssetBytes && !isNonEmptyString(meta.notes)) {
    add(
      'over-budget-single-unannotated',
      `单素材 ${sizeBytes} bytes 超过预算 ${limits.maxAssetBytes} bytes，且 notes 未注记理由`,
      'notes',
    );
  }
  if (typeof totalBytes === 'number' && totalBytes > limits.maxTotalBytes && !isNonEmptyString(meta.notes)) {
    add(
      'over-budget-total-unannotated',
      `素材总量 ${totalBytes} bytes 超过预算 ${limits.maxTotalBytes} bytes，且 notes 未注记理由`,
      'notes',
    );
  }

  return violations;
}

function readMeta(metaPath, violations) {
  if (!existsSync(metaPath)) {
    violations.push({ code: 'meta-not-found', message: `缺少出生证明边车：${basename(metaPath)}` });
    return null;
  }
  let raw;
  try {
    raw = readFileSync(metaPath, 'utf8');
  } catch (error) {
    violations.push({ code: 'meta-parse-error', message: `无法读取 ${basename(metaPath)}：${error instanceof Error ? error.message : String(error)}` });
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    violations.push({ code: 'meta-parse-error', message: `不是合法 JSON：${error instanceof Error ? error.message : String(error)}` });
    return null;
  }
  if (!isPlainObject(parsed)) {
    violations.push({ code: 'meta-invalid', message: '出生证明必须是 JSON 对象' });
    return null;
  }
  return parsed;
}

/**
 * 校验单个素材文件（及其同目录 `<file>.meta.json`）。
 * options: { rootDir?, limits?, totalBytes?, displayPath? }
 */
export function validateAssetFile(assetPath, options = {}) {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const rootDir = options.rootDir ?? dirname(assetPath);
  const displayPath = options.displayPath
    ?? relative(rootDir, assetPath).replace(/\\/g, '/')
    ?? basename(assetPath);
  const metaPath = sidecarPathFor(assetPath);
  const violations = [];

  if (!existsSync(assetPath)) {
    violations.push({ code: 'asset-not-found', message: `素材文件不存在：${displayPath || basename(assetPath)}` });
    return {
      assetPath,
      metaPath,
      displayPath: displayPath || basename(assetPath),
      ok: false,
      violations,
      sizeBytes: 0,
      sha256: null,
      metaFound: existsSync(metaPath),
    };
  }

  let stats;
  try {
    stats = statSync(assetPath);
  } catch (error) {
    violations.push({ code: 'asset-not-found', message: `无法读取素材文件：${error instanceof Error ? error.message : String(error)}` });
    return {
      assetPath, metaPath, displayPath: displayPath || basename(assetPath), ok: false, violations,
      sizeBytes: 0, sha256: null, metaFound: existsSync(metaPath),
    };
  }
  if (!stats.isFile()) {
    violations.push({ code: 'asset-not-found', message: `不是普通文件：${displayPath || basename(assetPath)}` });
    return {
      assetPath, metaPath, displayPath: displayPath || basename(assetPath), ok: false, violations,
      sizeBytes: 0, sha256: null, metaFound: existsSync(metaPath),
    };
  }

  const bytes = readFileSync(assetPath);
  const actualSha = sha256Buffer(bytes);
  const sizeBytes = bytes.length;

  const formatViolation = validateFormat(assetPath, bytes);
  if (formatViolation) violations.push(formatViolation);

  const meta = readMeta(metaPath, violations);
  if (meta) {
    violations.push(...validateMetaFields(meta, {
      expectedFile: displayPath || basename(assetPath),
      actualSha,
      sizeBytes,
      limits,
      totalBytes: options.totalBytes,
    }));
  }

  return {
    assetPath,
    metaPath,
    displayPath: displayPath || basename(assetPath),
    ok: violations.length === 0,
    violations,
    sizeBytes,
    sha256: actualSha,
    metaFound: meta !== null,
  };
}

function walkFiles(dirPath, collected) {
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name);
    // W-185 · 件1（W-181 O-4）：符号链接显式报错，不得静默跳过。
    // symlink 会让「发布前合规校验」的文件清单与实际入库内容脱钩（链接指向目录外/后续被换），
    // 所以目录扫描遇到 symlink 一律拒绝并给出可定位的错误码，由 validateDirectory 汇总失败。
    if (entry.isSymbolicLink()) {
      throw new Error(
        `asset-compliance: 符号链接不得出现在素材目录：${toPosix(full)}（symlink-denied；` +
          '请改为实体文件并各自附出生证明边车）',
      );
    }
    if (entry.isDirectory()) walkFiles(full, collected);
    else if (entry.isFile()) collected.push(full);
  }
}

function toPosix(path) {
  return path.replace(/\\/g, '/');
}

/** 校验目录（递归）：每个素材候选都要有合法边车；边车指向缺失文件也会失败。 */
export function validateDirectory(dirPath, options = {}) {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const rootDir = dirPath;
  const allFiles = [];
  walkFiles(dirPath, allFiles);

  const metaByAsset = new Map();
  const assetCandidates = new Set();
  for (const file of allFiles) {
    const rel = toPosix(relative(rootDir, file));
    if (file.endsWith(META_SUFFIX)) {
      const assetRel = rel.slice(0, -META_SUFFIX.length);
      metaByAsset.set(assetRel, file);
      continue;
    }
    if (isIgnoredDirectoryFile(file)) continue;
    // B-1：不再按图像扩展名白名单收集——非 .meta.json 且不在显式忽略清单的文件全部参与校验。
    assetCandidates.add(rel);
  }
  for (const assetRel of metaByAsset.keys()) assetCandidates.add(assetRel);

  const sortedRel = [...assetCandidates].sort();
  let totalBytes = 0;
  for (const rel of sortedRel) {
    const abs = join(rootDir, ...rel.split('/'));
    if (existsSync(abs)) {
      try {
        const stat = statSync(abs);
        if (stat.isFile()) totalBytes += stat.size;
      } catch { /* 读取失败由 validateAssetFile 报 asset-not-found */ }
    }
  }

  const results = sortedRel.map((rel) => {
    const abs = join(rootDir, ...rel.split('/'));
    return validateAssetFile(abs, { rootDir, limits, totalBytes, displayPath: rel });
  });

  const passed = results.filter(result => result.ok).length;
  const failed = results.length - passed;
  return {
    target: dirPath,
    ok: failed === 0,
    results,
    totalBytes,
    limits,
    summary: {
      assets: results.length,
      passed,
      failed,
      violations: results.reduce((sum, result) => sum + result.violations.length, 0),
    },
  };
}

/**
 * 校验一个或多个目标路径（文件或目录）。
 * - 文件：必须带同目录 `<file>.meta.json`；多个文件参数共享总量预算口径；
 * - 目录：递归扫描，目录内素材共享总量预算口径；
 * - 目标不存在：返回 asset-not-found 失败（exit 1），不是用法错误。
 */
export function validateTargets(targets, options = {}) {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const results = [];
  const fileTargets = [];

  for (const target of targets) {
    if (!existsSync(target)) {
      results.push({
        assetPath: target,
        metaPath: sidecarPathFor(target),
        displayPath: toPosix(target),
        ok: false,
        violations: [{ code: 'asset-not-found', message: `目标不存在：${toPosix(target)}` }],
        sizeBytes: 0,
        sha256: null,
        metaFound: false,
      });
      continue;
    }
    const stat = statSync(target);
    if (stat.isDirectory()) {
      results.push(...validateDirectory(target, { limits }).results);
    } else if (stat.isFile()) {
      fileTargets.push(target);
    } else {
      results.push({
        assetPath: target,
        metaPath: sidecarPathFor(target),
        displayPath: toPosix(target),
        ok: false,
        violations: [{ code: 'asset-not-found', message: `不是普通文件或目录：${toPosix(target)}` }],
        sizeBytes: 0,
        sha256: null,
        metaFound: false,
      });
    }
  }

  if (fileTargets.length > 0) {
    const totalBytes = fileTargets.reduce((sum, file) => {
      try {
        const stat = statSync(file);
        return stat.isFile() ? sum + stat.size : sum;
      } catch { return sum; }
    }, 0);
    for (const file of fileTargets) {
      results.push(validateAssetFile(file, {
        rootDir: dirname(file),
        limits,
        totalBytes,
        displayPath: basename(file),
      }));
    }
  }

  results.sort((left, right) => left.displayPath.localeCompare(right.displayPath));
  const passed = results.filter(result => result.ok).length;
  const failed = results.length - passed;
  const totalBytes = results.reduce((sum, result) => sum + (result.sizeBytes ?? 0), 0);
  return {
    ok: failed === 0,
    results,
    totalBytes,
    limits,
    summary: {
      assets: results.length,
      passed,
      failed,
      violations: results.reduce((sum, result) => sum + result.violations.length, 0),
    },
  };
}
