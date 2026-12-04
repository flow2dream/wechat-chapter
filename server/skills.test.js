import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSkillBundleZip, getSkill, getSkillForAgent, isPublicSkillRequest, listSkills, readSkillFile } from './skills.js';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicBase = 'https://bangnote.cn';

test('listSkills includes wechat-article pack with download urls', () => {
  const skills = listSkills(rootDir, { publicBase });
  const article = skills.find(item => item.id === 'wechat-article');
  assert.ok(article, 'wechat-article skill should ship with the app');
  assert.match(article.downloads.bundleUrl, /bundle\.zip$/);
  assert.ok(article.revision);
  assert.ok(article.guide?.prompt?.includes('wechat_get_skill'));
  assert.ok(article.guide?.prompt?.includes('停止写稿'));
  assert.ok(!String(article.guide?.prompt || '').includes('.cursor/'));
});

test('getSkill and file readers return markdown and reject unsafe ids', () => {
  const skill = getSkill(rootDir, 'wechat-article', { publicBase });
  assert.ok(skill.skillMarkdown.includes('BANG'));
  assert.ok(skill.skillMarkdown.includes('wechat_get_skill'));
  assert.ok(skill.revision);
  assert.equal(skill.downloads.jsonUrl, 'https://bangnote.cn/api/skills/wechat-article');
  const raw = readSkillFile(rootDir, 'wechat-article', 'SKILL.md');
  assert.ok(raw.buffer.includes('BANG'));
  const sources = readSkillFile(rootDir, 'wechat-article', 'references/sources.md');
  assert.ok(sources.buffer.includes('微博'));
  assert.equal(getSkill(rootDir, '../etc/passwd'), null);
  assert.equal(readSkillFile(rootDir, 'wechat-article', 'references/../SKILL.md'), null);
});

test('getSkillForAgent returns SKILL.md by default and a single reference on demand', () => {
  const main = getSkillForAgent(rootDir, 'wechat-article', { publicBase });
  assert.equal(main.path, 'SKILL.md');
  assert.ok(main.content.includes('BANG'));
  assert.ok(main.files.some(file => file.path === 'references/evolution.md'));
  const ref = getSkillForAgent(rootDir, 'wechat-article', { path: 'references/examples.md', publicBase });
  assert.equal(ref.path, 'references/examples.md');
  assert.ok(ref.content.includes('rationale'));
  assert.equal(getSkillForAgent(rootDir, 'wechat-article', { path: 'references/nope.md' }), null);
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
