#!/usr/bin/env node
/**
 * check-release.mjs —— 发布门禁：package.json / CHANGELOG.md / git tag 三者版本一致
 *
 * 零依赖，Node >= 20。退出码：0 = 一致；1 = 不一致。
 *
 * 本仓现状（local-sync）：
 * - package.json 里 `private: true`，不发布到 npm（CHANGELOG 头部亦有说明）；
 *   发布面靠 `npm pack` + tarball，脚本不查询 npm registry。
 * - 若仓库没有任何 semver tag，tag 一致性降级为 WARN，不计入退出码；
 *   当前仓库只有一个 tag v0.1.0。
 */

import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const pkgVersion = pkg.version;

function readChangelogVersion() {
  const file = join(root, 'CHANGELOG.md');
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  const m = text.match(/^##\s*\[?v?(\d+\.\d+\.\d+)\]?/m);
  return m ? m[1] : null;
}

function readLatestTag() {
  let out;
  try {
    out = execFileSync('git', ['-C', root, 'tag', '--list'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return { available: false, tag: null };
  }
  const tags = out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((tag) => {
      const m = tag.match(/^v?(\d+)\.(\d+)\.(\d+)$/);
      return m ? { tag, parts: [+m[1], +m[2], +m[3]] } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]);
  return { available: true, tag: tags.length ? tags[0].tag : null };
}

const failures = [];
const warnings = [];

const changelogVersion = readChangelogVersion();
const { available: gitAvailable, tag: latestTag } = readLatestTag();

if (changelogVersion === null) {
  failures.push('CHANGELOG.md 不存在或找不到 "## [x.y.z]" 版本段');
} else if (changelogVersion !== pkgVersion) {
  failures.push(`CHANGELOG 最新段 ${changelogVersion} ≠ package.json ${pkgVersion}`);
}

if (!gitAvailable) {
  warnings.push('无法读取 git tag（git 不可用或不在 git 仓库内），跳过 tag 一致性校验');
} else if (latestTag === null) {
  warnings.push('仓库还没有 semver tag，跳过 tag 一致性校验');
} else if (latestTag.replace(/^v/, '') !== pkgVersion) {
  failures.push(`最新 git tag ${latestTag} ≠ package.json ${pkgVersion}`);
}

console.log(`[check-release] package.json     : ${pkgVersion}`);
console.log(`[check-release] CHANGELOG 最新段 : ${changelogVersion ?? '(缺失)'}`);
console.log(`[check-release] 最新 git tag     : ${gitAvailable ? latestTag ?? '(无)' : '(不可用)'}`);
for (const w of warnings) console.log(`[check-release] WARN: ${w}`);

if (failures.length > 0) {
  for (const f of failures) console.log(`[check-release] FAIL: ${f}`);
  process.exitCode = 1;
} else {
  console.log('[check-release] OK：三者版本一致');
}