/**
 * import-graph —— W-106 断言 2 / 6 / 8 的取证工具：真 import 图（TS AST 解析），非字符串搜索。
 *
 * 为什么不用 grep：工单 §七·五③——`grep -r "audio"` 会命中注释与变量名，假绿假红都会出现。
 * 这里用 TypeScript 编译器 API 读 import 声明（静态 import / export-from / 动态 import()），
 * 再按解析规则落到真实文件：
 *   - 相对路径：尝试原样 / +.ts / +/index.ts；`.js` 后缀映射回 `.ts`（本仓源码直引风格，enso 内部即此写法）
 *   - `@mildwinter/shared[/sub]`、`@mildwinter/enso[/sub]`：读各自 package.json 的 exports 映射
 *     （exports 就是本单第 0 步落下的契约——解析走契约，不走目录猜）
 *   - 其余裸包（vitest / typescript / node 内建）：external，不入图、不展开
 *
 * 【可证伪性】闭包函数对"多了一条 audio import"必然敏感：新增 import 声明 → 新文件入集 →
 * 断言集合相交非空即红。bundle-isolation.test.ts 里的证伪演练见验收报告。
 */

import * as ts from 'typescript';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname ?? '.', '..', '..', '..', '..', '..');

/** workspace 包名 → 包根目录（读 exports 用） */
const WORKSPACE_PACKAGES: Readonly<Record<string, string>> = {
  '@mildwinter/shared': join(ROOT, 'packages', 'shared'),
  '@mildwinter/enso': join(ROOT, 'packages', 'enso'),
  '@mildwinter/runtime': join(ROOT, 'packages', 'runtime'),
};

function readExports(packageDir: string): Record<string, string> {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as {
    exports?: Record<string, string>;
  };
  return manifest.exports ?? {};
}

/** 相对落盘：把 specifier 的目标解析成真实文件（含 .js→.ts 与 /index.ts 回退）。 */
function resolveRelativeFile(fromFile: string, spec: string): string | null {
  const base = resolve(dirname(fromFile), spec);
  const candidates = [base];
  if (base.endsWith('.js')) candidates.push(base.slice(0, -3) + '.ts');
  candidates.push(base + '.ts', join(base, 'index.ts'));
  for (const c of candidates) {
    if (existsSync(c) && c.endsWith('.ts')) return c;
  }
  return null;
}

/** workspace 包子路径 → exports 映射目标文件；不匹配（未导出）返回 null。 */
function resolveWorkspaceFile(packageDir: string, subpath: string): string | null {
  const exports = readExports(packageDir);
  const key = subpath === '' ? '.' : './' + subpath;
  const target = exports[key];
  if (target === undefined) return null; // exports 真在拦：未导出即解析失败
  return resolve(packageDir, target);
}

/** 单文件的 import 声明收集（静态 import / export from / 动态 import()）。 */
export function collectImportSpecifiers(file: string): readonly string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
  const specs: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specs.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specs.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0] as ts.Expression)
    ) {
      specs.push((node.arguments[0] as ts.StringLiteral).text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specs;
}

/** 单个 specifier 的解析结果。 */
export interface ResolvedImport {
  readonly specifier: string;
  readonly kind: 'relative' | 'workspace' | 'external' | 'unresolved';
  /** kind=relative/workspace 时为绝对文件路径；unresolved 时为 null。 */
  readonly file: string | null;
}

export function resolveImport(fromFile: string, specifier: string): ResolvedImport {
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const file = resolveRelativeFile(fromFile, specifier);
    return { specifier, kind: file === null ? 'unresolved' : 'relative', file };
  }
  for (const [name, dir] of Object.entries(WORKSPACE_PACKAGES)) {
    if (specifier === name || specifier.startsWith(name + '/')) {
      const sub = specifier.slice(name.length).replace(/^\//, '');
      const file = resolveWorkspaceFile(dir, sub);
      return { specifier, kind: file === null ? 'unresolved' : 'workspace', file };
    }
  }
  return { specifier, kind: 'external', file: null };
}

/**
 * 从入口出发的 import 图传递闭包（只展开仓库内文件；external 不展开）。
 * 返回绝对路径集合（含入口自身）。
 */
export function importClosure(entryFile: string): Set<string> {
  const seen = new Set<string>();
  const queue: string[] = [resolve(entryFile)];
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    for (const spec of collectImportSpecifiers(file)) {
      const r = resolveImport(file, spec);
      if (r.file !== null && !seen.has(r.file)) queue.push(r.file);
    }
  }
  return seen;
}

/** 相对仓库根的展示路径（报告/断言消息用）。 */
export function rel(file: string): string {
  return relative(ROOT, file).replace(/\\/g, '/');
}

/** 统计一组文件里「specifier 以 prefix 开头的直接 import 语句」条数（断言 2 口径：直接、不数传递）。
 *  调用方应只传消费方 src/** 文件（tests 不是消费方源码，不计数）。 */
export function countDirectImports(files: Iterable<string>, prefix: string): number {
  let count = 0;
  for (const file of files) {
    for (const spec of collectImportSpecifiers(file)) {
      if (spec === prefix || spec.startsWith(prefix + '/')) count += 1;
    }
  }
  return count;
}

export { ROOT };
