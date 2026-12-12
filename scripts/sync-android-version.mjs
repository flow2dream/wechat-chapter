#!/usr/bin/env node
// 把 src/app/version.json 的版本同步到 android/app/build.gradle 的 versionCode / versionName。
// 在 `npx cap sync android` 之后、`gradlew assemble*` 之前运行，避免每次生成的工程都是默认 1 / "1.0"。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const versionFile = resolve(root, 'src/app/version.json');
const gradleFile = resolve(root, 'android/app/build.gradle');

if (!existsSync(versionFile)) {
  console.error(`找不到 ${versionFile}，先确认 App 版本文件存在。`);
  process.exit(1);
}
if (!existsSync(gradleFile)) {
  console.error(`找不到 ${gradleFile}，请先执行 npx cap add android / npx cap sync android。`);
  process.exit(1);
}

const raw = JSON.parse(readFileSync(versionFile, 'utf8'));
const version = String(raw.version || '0.0.0').trim();
const parts = version.split(/[.+-]/).map(part => Number.parseInt(part, 10));
const [major = 0, minor = 0, patch = 0] = parts;
// 单调递增：2.1.90 → 2001090；2.2.0 → 2002000；3.0.0 → 3000000。
// 每段留 3 位余量，patch 可到 999，minor 可到 999。
const versionCode = major * 1_000_000 + minor * 1_000 + patch;
if (!Number.isFinite(versionCode) || versionCode < 1) {
  console.error(`无法从 "${version}" 计算出合法 versionCode。`);
  process.exit(1);
}

const before = readFileSync(gradleFile, 'utf8');
const code = /^([ \t]*versionCode[ \t]+)\d+(?=[ \t]*(?:\/\/|$))/m;
const name = /^([ \t]*versionName[ \t]+)"[^"\r\n]*"(?=[ \t]*(?:\/\/|$))/m;
if (!code.test(before) || !name.test(before)) {
  console.error('未能匹配到 versionCode / versionName，android/app/build.gradle 格式可能变了。');
  process.exit(1);
}
const gradle = before.replace(code, (_, prefix) => prefix + versionCode)
  .replace(name, (_, prefix) => `${prefix}"${version}"`);
if (gradle !== before) writeFileSync(gradleFile, gradle, 'utf8');
console.log(`android: versionCode ${versionCode}, versionName "${version}"`);
