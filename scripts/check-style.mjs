// scripts/check-style.mjs
// 统一风格硬约束检查：命名、文件头、编码、导入路径、注释语言、版本一致性与旧路径残留。
// 使用方式：node scripts/check-style.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'dev-dist',
  'electron-dist',
  'release',
  'build',
  '.git',
  '.cache',
  '.moss',
  '.trae',
  '.qoder',
  '.codebuddy',
  '.screenshots',
  'coverage',
]);

const ROOT_ONLY_SKIP_DIRS = new Set([
  '研究',
  'prd',
  '__system__',
  'tmp',
  'agent',
  'skills',
  'docs',
]);

const SKIP_REL_PREFIXES = [
  'UI/WebUI/public/draco/',
  'UI/WebUI/public/libarchive/',
  'UI/WebUI/public/spessasynth/',
  'UI/WebUI/public/soundfonts/',
  'UI/TUI/.cache/',
  'UI/TUI/dist/',
];

const SKIP_REL_FILES = new Set(['UI/WebUI/src/styles/shadcn-tailwind.css', 'Starter.txt']);

const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.html', '.ps1']);
const JS_LIKE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const PATH_HEADER_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.ps1']);

const NODE_BUILTINS = new Set([
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'diagnostics_channel',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'stream',
  'string_decoder',
  'sys',
  'timers',
  'tls',
  'trace_events',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
  'zlib',
]);

const DIR_NAME_EXCEPTIONS = new Set([
  'UI/WebUI',
  'UI/TUI',
  'UI/ServerUI',
  'UI/GUI',
  'src/modules/tools/run_code',
  'src/modules/tools/use_command',
]);

const TSX_NAME_ALLOWLIST = new Set([
  'UI/WebUI/src/main.tsx',
  'UI/ServerUI/src/main.tsx',
  'UI/TUI/src/entry.tsx',
  'UI/TUI/src/ink/ink.tsx',
]);

const KEBAB_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HOOK_RE = /^use[A-Z][A-Za-z0-9]*$/;
const PASCAL_RE = /^[A-Z][A-Za-z0-9]*$/;

const errors = [];

function addError(category, file, message) {
  errors.push({ category, file, message });
}

function isSkipped(rel) {
  if (SKIP_REL_FILES.has(rel)) return true;
  if (SKIP_REL_PREFIXES.some((prefix) => rel.startsWith(prefix))) return true;
  return false;
}

function collectFiles(dir = ROOT, relDir = '', out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      if (!relDir && ROOT_ONLY_SKIP_DIRS.has(entry.name)) continue;
      if (isSkipped(`${rel}/`)) continue;
      collectFiles(full, rel, out);
    } else if (entry.isFile()) {
      if (isSkipped(rel)) continue;
      if (CODE_EXTS.has(path.extname(entry.name))) out.push(rel);
    }
  }
  return out;
}

function stripExtension(name) {
  return name.replace(/\.(tsx?|jsx?|mjs|cjs|json|css|html|ps1)$/i, '');
}

function stripRoleSuffix(base) {
  return base
    .replace(/\.d$/, '')
    .replace(/\.test$/, '')
    .replace(/\.spec$/, '')
    .replace(/\.worker$/, '');
}

function baseNameForRule(rel) {
  const name = path.posix.basename(rel);
  if (name.endsWith('.d.ts')) return name.slice(0, -'.d.ts'.length);
  const ext = path.posix.extname(name);
  return stripRoleSuffix(stripExtension(name.slice(0, -ext.length)));
}

function checkEncoding(rel, raw) {
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    addError('encoding', rel, '文件包含 UTF-8 BOM');
  }
  const text = raw.toString('utf8');
  if (text.includes('\r')) addError('encoding', rel, '文件包含 CRLF/CR 换行');
  if (!text.endsWith('\n')) addError('encoding', rel, '缺少末尾换行');
  if (/\n\n+$/.test(text)) addError('encoding', rel, '文件末尾存在多余空行');
  if (/^[ \t]*\t/m.test(text)) addError('encoding', rel, '存在 Tab 缩进');
}

function checkHeader(rel, text) {
  const ext = path.posix.extname(rel);
  if (!PATH_HEADER_EXTS.has(ext)) return;
  const lines = text.replace(/^\uFEFF/, '').split('\n');
  let idx = 0;
  if (lines[0]?.startsWith('#!')) idx = 1;
  const first = lines[idx] ?? '';
  if (ext === '.css') {
    if (!first.startsWith('/* ') || !first.includes(rel)) {
      addError('header', rel, `首行应为包含仓库相对路径的 CSS 注释：/* ${rel}`);
    }
    return;
  }
  if (ext === '.ps1') {
    if (first.trim() !== `# ${rel}`) addError('header', rel, `首行应为：# ${rel}`);
    return;
  }
  if (first.trim() !== `// ${rel}`) addError('header', rel, `首行应为：// ${rel}`);
}

function checkNaming(rel) {
  const parts = rel.split('/');
  for (let i = 1; i < parts.length - 1; i++) {
    const dirRel = parts.slice(0, i + 1).join('/');
    if (DIR_NAME_EXCEPTIONS.has(dirRel)) continue;
    if (parts[i].startsWith('.')) continue;
    if (!KEBAB_RE.test(parts[i])) addError('naming', dirRel, '目录名应为 kebab-case');
  }

  const ext = path.posix.extname(rel);
  const base = path.posix.basename(rel);
  const ruleBase = baseNameForRule(rel);
  if (ext === '.tsx') {
    if (PASCAL_RE.test(ruleBase)) return;
    if (TSX_NAME_ALLOWLIST.has(rel)) return;
    if (!KEBAB_RE.test(ruleBase)) addError('naming', rel, 'TSX 组件文件应为 PascalCase');
    return;
  }
  if (ext === '.ts' || ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
    if (KEBAB_RE.test(ruleBase)) return;
    if (/^use[A-Z][A-Za-z0-9]*$/.test(ruleBase)) return;
    if (/^[a-z][a-z0-9-]*\.config$/.test(ruleBase)) return;
    addError('naming', rel, `${base} 不符合 kebab-case / useXxx / *.config 命名规则`);
    return;
  }
  if (ext === '.css' || ext === '.html' || ext === '.ps1') {
    if (KEBAB_RE.test(ruleBase)) return;
    if (ruleBase === 'index' || ruleBase === 'popup' || ruleBase === 'offscreen') return;
    addError('naming', rel, `${base} 不符合 kebab-case 命名规则`);
  }
}

function hasJsxLike(base) {
  return base.endsWith('.tsx') || base.endsWith('.jsx');
}

function scriptKindFor(rel) {
  const ext = path.posix.extname(rel);
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function walkModuleSpecifiers(sourceFile, visit) {
  function visitNode(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      visit(node.moduleSpecifier);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      visit(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const expr = node.moduleReference.expression;
      if (ts.isStringLiteral(expr)) visit(expr);
    } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const first = node.arguments[0];
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if ((isDynamicImport || isRequire) && ts.isStringLiteral(first)) visit(first);
    }
    ts.forEachChild(node, visitNode);
  }
  visitNode(sourceFile);
}

function checkImportSpecifiers(rel, text) {
  const ext = path.posix.extname(rel);
  if (ext !== '.ts' && ext !== '.tsx') return;
  const isViteConfig = path.posix.basename(rel) === 'vite.config.ts';
  const sourceFile = ts.createSourceFile(
    rel,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(rel),
  );
  walkModuleSpecifiers(sourceFile, (literal) => {
    const spec = literal.text;
    if (spec.startsWith('@/') || /^@(?:gui|core|utils|cli|plugins)(?:\/|$)/.test(spec)) {
      addError('imports', rel, `禁止使用路径别名：${spec}`);
      return;
    }
    if (spec.startsWith('.')) {
      // Vite 原生配置加载器要求相对导入显式带扩展名；仅 vite.config.ts 豁免，业务 TS 仍禁止
      if (!isViteConfig && /\.(?:cjs|js|jsx|ts|tsx)$/.test(spec)) {
        addError('imports', rel, `TS/TSX 相对导入不允许带脚本扩展名：${spec}`);
      }
      return;
    }
    if (NODE_BUILTINS.has(spec.split('/')[0]) && !spec.startsWith('node:')) {
      addError('imports', rel, `Node 内置模块缺少 node: 前缀：${spec}`);
    }
  });
}

function extractComments(rel, text) {
  const ext = path.posix.extname(rel);
  if (JS_LIKE_EXTS.has(ext)) {
    const sourceFile = ts.createSourceFile(
      rel,
      text,
      ts.ScriptTarget.Latest,
      true,
      scriptKindFor(rel),
    );
    const ranges = new Map();
    const collect = (pos) => {
      if (pos == null) return;
      for (const range of ts.getLeadingCommentRanges(text, pos) ?? []) {
        ranges.set(`${range.pos}:${range.end}`, range);
      }
      for (const range of ts.getTrailingCommentRanges(text, pos) ?? []) {
        ranges.set(`${range.pos}:${range.end}`, range);
      }
    };
    collect(0);
    const visit = (node) => {
      collect(node.getFullStart());
      collect(node.getEnd());
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return [...ranges.values()].map((range) => text.slice(range.pos, range.end));
  }
  if (ext === '.css') {
    return [...text.matchAll(/\/\*[\s\S]*?\*\//g)].map((m) => m[0]);
  }
  if (ext === '.html') {
    return [...text.matchAll(/<!--[\s\S]*?-->/g)].map((m) => m[0]);
  }
  if (ext === '.ps1') {
    return text
      .split('\n')
      .filter((line) => line.trim().startsWith('#'))
      .map((line) => line.trim());
  }
  return [];
}

const LEGAL_WORDS = [
  'copyright',
  'license',
  'spdx',
  'permission is hereby granted',
  '// eslint-disable',
  '/* eslint-disable',
  'eslint-enable',
  'vite-ignore',
  'prettier-ignore',
];

const JSDOC_TAG_RE =
  /^@(?:param|returns?|throws?|deprecated|example|see|link|type|typedef|property|template|overload|internal|public|private|readonly|abstract|since|default|license|author)\b/i;

const COMMON_PROSE = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'when',
  'only',
  'not',
  'are',
  'was',
  'will',
  'can',
  'should',
  'must',
  'used',
  'use',
  'all',
  'any',
  'but',
  'has',
  'have',
  'its',
  'our',
  'you',
  'your',
  'they',
  'them',
  'then',
  'than',
  'also',
  'via',
  'does',
]);

function hasCommonProse(text) {
  const cleaned = text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[`'"][^`'"]*[`'"]/g, ' ')
    .replace(/\b[\w$]+(?:_[\w$]+)+\b/g, ' ')
    .replace(/\b[\w$]+(?:\.[\w$]+)+\b/g, ' ');
  const words = cleaned.match(/[A-Za-z]{2,}/g) ?? [];
  return words.some((word) => word === word.toLowerCase() && COMMON_PROSE.has(word));
}

function isAllowedEnglishComment(rel, comment) {
  // 三斜线引用指令属于编译指令，必须保留原文
  if (/^\/\/\/\s*<(?:reference|amd-module|amd-dependency)\b/.test(comment.trimStart())) {
    return true;
  }
  const normalized = comment
    .replace(/^\/[/*]+/, '')
    .replace(/^\*+\/?/, '')
    .replace(/\*\/$/, '')
    .replace(/^<!--/, '')
    .replace(/-->$/, '')
    .replace(/^#\s*/, '')
    .trim();
  if (!normalized) return true;
  if (/[\u3400-\u9fff]/.test(normalized)) return true;
  if ([...LEGAL_WORDS].some((word) => normalized.toLowerCase().includes(word))) return true;
  if (normalized === `// ${rel}` || normalized.startsWith(rel)) return true;
  if (/^(?:@ts-expect-error|@ts-ignore|@ts-nocheck)\b/.test(normalized)) {
    return true;
  }
  if (/^@(?:type|typedef|template)\b/.test(normalized)) {
    return true;
  }
  // 纯技术注释：REST 路由说明、结构示例、带中文标点/箭头的技术映射
  if (/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i.test(normalized)) {
    return true;
  }
  if (/^(?:\{|\[)/.test(normalized)) {
    return true;
  }
  if (/^U\+[0-9A-F]/i.test(normalized)) {
    return true;
  }
  if (/^\/?[\w./-]+(?:\?[\w=&|%.:-]+)?$/.test(normalized)) {
    return true;
  }
  const noCommonProse = !hasCommonProse(normalized);
  if (noCommonProse) {
    // 纯技术/代码/协议/标识符渲染类注释：不包含自然语言常用词，允许保留英文技术记号
    if (/<[^>]+>/.test(normalized)) return true;
    if (/\bESC\b|\\e[\[\]\\]|\\x1b/i.test(normalized)) return true;
    if (/→|->|——/.test(normalized)) return true;
    if (/[=(){}|×÷\[\]/]/.test(normalized)) return true;
    if (/^[\w.-]+(?:\s*[|/]\s*[\w.-]+)+$/.test(normalized)) return true;
    if (/^[\w.-]+(?:\s*,\s*[\w.-]+)+$/.test(normalized)) return true;
    if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(normalized)) return true;
    if (/^[A-Z][\w-]*(?:\s+[A-Z][\w-]*){0,3}$/.test(normalized)) return true;
    if (/#\d+\b|[A-Za-z]:\\/.test(normalized)) return true;
  }
  if (/[\u3000-\u303f\uff00-\uffef]/.test(normalized) && noCommonProse) {
    return true;
  }
  const lines = normalized
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*\s?/, '').trim())
    .filter(Boolean);
  for (const line of lines) {
    if (!line) continue;
    if (
      /^(?:@param|@returns?|@throws?|@type|@typedef|@property|@template|@overload|@see|@link)\b/.test(
        line,
      )
    ) {
      const rest = line.replace(/^@\w+\s+(?:\{[^}]*\}\s+)?(?:\[?[$\w.]+\]?\??\s*)?/, '').trim();
      if (!rest) continue;
      if (/[\u3400-\u9fff]/.test(rest)) continue;
      if (line.match(JSDOC_TAG_RE) && isTechnicalOnly(rest)) continue;
      return false;
    }
    if (isTechnicalOnly(line)) continue;
    const words = line
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/`[^`]*`/g, ' ')
      .replace(/['"][^'"]*['"]/g, ' ')
      .match(/[A-Za-z]{2,}/g);
    if (words && words.length >= 2) return false;
  }
  return true;
}

function isTechnicalOnly(text) {
  const cleaned = text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\b[A-Za-z]:\\[^\s]*/g, ' ')
    .replace(/~\/[\w.*?=&{}~/-]+/g, ' ')
    .replace(/@?[\w.-]+\/[\w.*?=&{}~/-]+/g, ' ')
    .replace(/\.{1,2}\/[\w.*?=&{}~/-]+/g, ' ')
    .replace(/#[0-9a-fA-F]{3,8}\b/g, ' ')
    .replace(/\bU\+[0-9A-F-]+\b/gi, ' ')
    .replace(/\b[A-Za-z]+_[A-Za-z0-9_]+\b/g, ' ')
    .replace(/\b[a-z]+[A-Z][A-Za-z0-9]*\b/g, ' ')
    .replace(/\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b/g, ' ')
    .replace(/→|->/g, ' ');
  const words = cleaned.match(/[A-Za-z]{3,}/g) ?? [];
  return words.length <= 1 && !hasCommonProse(cleaned);
}

function checkComments(rel, text) {
  for (const comment of extractComments(rel, text)) {
    if (!isAllowedEnglishComment(rel, comment)) {
      addError(
        'comments',
        rel,
        `存在未统一为中文的英文注释：${comment.replace(/\s+/g, ' ').slice(0, 90)}`,
      );
    }
  }
}

function checkLegacyWebuiRefs(rel, text) {
  if (!/\.(?:ts|tsx|js|mjs|css|html|md)$/.test(rel)) return;
  const matches = [
    ...text.matchAll(/(?<!dist\/)\bwebui\/(?:src|compat|scripts|public|index\.html)/g),
  ];
  if (matches.length > 0) {
    addError('legacy-path', rel, `残留旧 webui 路径引用 ${matches.length} 处`);
  }
}

function checkVersionConsistency() {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = rootPkg.version;
  const packages = [
    'package.json',
    'UI/WebUI/package.json',
    'UI/TUI/package.json',
    'UI/ServerUI/package.json',
  ];
  for (const rel of packages) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      addError('version', rel, '文件不存在');
      continue;
    }
    const pkg = JSON.parse(fs.readFileSync(full, 'utf8'));
    if (pkg.version !== version)
      addError('version', rel, `版本 ${pkg.version} 与根版本 ${version} 不一致`);
  }
  const locks = [
    'package-lock.json',
    'UI/WebUI/package-lock.json',
    'UI/TUI/package-lock.json',
    'UI/ServerUI/package-lock.json',
  ];
  for (const rel of locks) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const lock = JSON.parse(fs.readFileSync(full, 'utf8'));
    if (lock.version !== version)
      addError('version', rel, `lock 顶层版本 ${lock.version} 与根版本 ${version} 不一致`);
    if (lock.packages?.['']?.version !== version) {
      addError('version', rel, `lock packages[""].version 与根版本 ${version} 不一致`);
    }
  }
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  if (!readme.includes(`Version-${version}-`)) {
    addError('version', 'README.md', `README 版本徽章未同步到 ${version}`);
  }
  const appVersionFile = path.join(ROOT, 'src/core/app-version.ts');
  if (
    !fs.existsSync(appVersionFile) ||
    !fs.readFileSync(appVersionFile, 'utf8').includes('APP_VERSION')
  ) {
    addError('version', 'src/core/app-version.ts', '缺少统一版本源 APP_VERSION');
  }
  const hardcoded = [
    'src/modules/mcp/client.ts',
    'src/modules/mcp/expose.ts',
    'src/modules/mcp/stdio.ts',
    'src/modules/im/adapters/wechat-ilink.ts',
  ];
  for (const rel of hardcoded) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (!text.includes('APP_VERSION')) addError('version', rel, '未使用统一版本源 APP_VERSION');
  }
}

function main() {
  const files = collectFiles();
  for (const rel of files) {
    const raw = fs.readFileSync(path.join(ROOT, rel));
    const text = raw.toString('utf8');
    checkEncoding(rel, raw);
    checkHeader(rel, text);
    checkNaming(rel);
    checkImportSpecifiers(rel, text);
    checkComments(rel, text);
    checkLegacyWebuiRefs(rel, text);
  }
  checkVersionConsistency();

  if (errors.length === 0) {
    console.log(`[style] passed: ${files.length} files checked`);
    return;
  }
  const grouped = new Map();
  for (const error of errors) {
    const bucket = grouped.get(error.category) ?? [];
    bucket.push(error);
    grouped.set(error.category, bucket);
  }
  for (const [category, list] of grouped) {
    console.log(`\n[style:${category}] ${list.length} issues`);
    for (const item of list.slice(0, 300)) {
      console.log(`  ${item.file}: ${item.message}`);
    }
    if (list.length > 300) console.log(`  ... 其余 ${list.length - 300} 条省略`);
  }
  console.error(`\n[style] failed: ${errors.length} issues across ${files.length} files`);
  process.exit(1);
}

main();
