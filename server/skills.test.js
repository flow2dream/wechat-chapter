import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSkill, listSkills } from './skills.js';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('listSkills includes wechat-article pack with guide', () => {
  const skills = listSkills(rootDir);
  const article = skills.find(item => item.id === 'wechat-article');
  assert.ok(article, 'wechat-article skill should ship with the app');
  assert.match(article.name, /wechat-article|微信|BANG/i);
  assert.ok(article.guide?.prompt?.includes('BANG'));
  assert.ok(article.guide?.rules?.some(rule => /微博/.test(rule)));
  assert.ok(article.files?.some(file => file.path === 'SKILL.md'));
});

test('getSkill returns markdown and rejects unsafe ids', () => {
  const skill = getSkill(rootDir, 'wechat-article');
  assert.ok(skill.skillMarkdown.includes('BANG'));
  assert.ok(skill.files.some(file => file.path === 'references/sources.md'));
  assert.equal(getSkill(rootDir, '../etc/passwd'), null);
  assert.equal(getSkill(rootDir, ''), null);
});
