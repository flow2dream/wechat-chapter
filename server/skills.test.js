import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSkillBundleZip, getSkill, isPublicSkillRequest, listSkills, readSkillFile } from './skills.js';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicBase = 'https://bangnote.cn';

test('listSkills includes wechat-article pack with download urls', () => {
  const skills = listSkills(rootDir, { publicBase });
  const article = skills.find(item => item.id === 'wechat-article');
  assert.ok(article, 'wechat-article skill should ship with the app');
  assert.match(article.downloads.skillMdUrl, /^https:\/\/bangnote\.cn\/api\/skills\/wechat-article\/download\/SKILL\.md$/);
  assert.match(article.downloads.bundleUrl, /bundle\.zip$/);
  assert.ok(article.guide?.prompt?.includes(article.downloads.skillMdUrl));
  assert.ok(article.guide?.prompt?.includes('.cursor/skills/wechat-article/'));
  assert.ok(article.guide?.rules?.some(rule => /微博/.test(rule)));
});

test('getSkill and file readers return markdown and reject unsafe ids', () => {
  const skill = getSkill(rootDir, 'wechat-article', { publicBase });
  assert.ok(skill.skillMarkdown.includes('BANG'));
  assert.equal(skill.downloads.jsonUrl, 'https://bangnote.cn/api/skills/wechat-article');
  const raw = readSkillFile(rootDir, 'wechat-article', 'SKILL.md');
  assert.ok(raw.buffer.includes('BANG'));
  const sources = readSkillFile(rootDir, 'wechat-article', 'references/sources.md');
  assert.ok(sources.buffer.includes('微博'));
  assert.equal(getSkill(rootDir, '../etc/passwd'), null);
  assert.equal(readSkillFile(rootDir, 'wechat-article', 'references/../SKILL.md'), null);
});

test('buildSkillBundleZip packs skill files', () => {
  const bundle = buildSkillBundleZip(rootDir, 'wechat-article');
  assert.ok(bundle);
  assert.equal(bundle.contentType, 'application/zip');
  assert.ok(bundle.buffer.length > 100);
  assert.match(bundle.filename, /wechat-article-skill\.zip/);
  bundle.cleanup();
});

test('isPublicSkillRequest only allows GET/HEAD skill paths', () => {
  assert.equal(isPublicSkillRequest({ method: 'GET', path: '/api/skills' }), true);
  assert.equal(isPublicSkillRequest({ method: 'HEAD', path: '/api/skills/wechat-article/download/SKILL.md' }), true);
  assert.equal(isPublicSkillRequest({ method: 'POST', path: '/api/skills' }), false);
  assert.equal(isPublicSkillRequest({ method: 'GET', path: '/api/overview' }), false);
});
