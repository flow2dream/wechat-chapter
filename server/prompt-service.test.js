import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPrompts, promptStages } from './prompt-catalog.js';
import { listPrompts, resolvePrompt, savePrompt, validatePrompt, resetPrompt } from './prompt-service.js';

function memoryStore() { const data = new Map(); return { getSetting: (key, fallback = null) => data.has(key) ? data.get(key) : fallback, saveSetting: (key, value) => { data.set(key, value); return value; }, deleteSetting: key => data.delete(key) }; }

test('all prompt stages have defaults and declared variables', () => { for (const stage of Object.keys(promptStages)) { assert.ok(defaultPrompts[stage]); assert.ok(promptStages[stage].variables.length > 0); } });
test('custom prompt variables are substituted and missing values are reported', () => { const store = memoryStore(); savePrompt('article', '主题 {{topic.title}}，账号 {{profile}}', store); const result = resolvePrompt('article', { topic: { title: '测试选题' } }, store); assert.match(result.text, /测试选题/); assert.ok(result.missing.includes('profile')); });
test('unknown variables and oversized prompts are rejected', () => { assert.throws(() => validatePrompt('article', '{{unknown}}'), /未声明变量/); assert.throws(() => validatePrompt('article', 'x'.repeat(20001)), /不能超过/); });
test('custom prompt saves with version and resets to default', () => { const store = memoryStore(); const saved = savePrompt('title', '只优化标题：{{title}}', store); assert.equal(saved.version, 1); assert.equal(listPrompts(store).find(item => item.id === 'title').custom, true); const reset = resetPrompt('title', store); assert.equal(reset.custom, false); assert.equal(reset.text, defaultPrompts.title); });
test('invalid saved prompt falls back to the built-in default', () => { const store = memoryStore(); store.saveSetting('prompt:article', { text: '{{bad}}', version: 4 }); assert.equal(resolvePrompt('article', {}, store).text, defaultPrompts.article); });
