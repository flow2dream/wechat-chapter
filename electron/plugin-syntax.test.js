import test from 'node:test';
import assert from 'node:assert/strict';
import { highlightJavaScript, tokenClassName } from '../src/plugin-syntax.js';

const joined = lines => lines.map(tokens => tokens.map(token => token.text).join(''));

test('为关键字、字符串、注释、数字和函数名分配不同 token 类型', () => {
  const source = [
    'const answer = 42; // 说明',
    'await transform({ article });',
    'const message = "a\\"b";',
  ].join('\n');
  const lines = highlightJavaScript(source);
  const flat = lines.flat();
  assert.ok(flat.some(token => token.type === 'keyword' && token.text === 'const'));
  assert.ok(flat.some(token => token.type === 'number' && token.text === '42'));
  assert.ok(flat.some(token => token.type === 'comment' && token.text.includes('说明')));
  assert.ok(flat.some(token => token.type === 'string' && token.text === '"a\\"b"'));
  assert.ok(flat.some(token => token.type === 'function' && token.text === 'transform'));
  assert.deepEqual(joined(lines), source.split('\n'));
});

test('跨行块注释状态延续，闭合后继续按代码着色', () => {
  const source = ['/* 第一行', ' * 第二行', ' */ const ready = true;'].join('\n');
  const lines = highlightJavaScript(source);
  assert.equal(lines[0].at(-1).type, 'comment');
  assert.equal(lines[1][0].type, 'comment');
  assert.ok(lines[2].some(token => token.type === 'comment'));
  assert.ok(lines[2].some(token => token.type === 'keyword' && token.text === 'const'));
  assert.ok(lines[2].some(token => token.type === 'literal' && token.text === 'true'));
  assert.deepEqual(joined(lines), source.split('\n'));
});

test('模板字符串跨行延续且所有文本可原样还原', () => {
  const source = ['const html = `第一行', '<b>${title}</b>', '`;'].join('\n');
  const lines = highlightJavaScript(source);
  assert.ok(lines[0].some(token => token.type === 'string'));
  assert.equal(lines[1][0].type, 'string');
  assert.equal(lines[2][0].type, 'string');
  assert.deepEqual(joined(lines), source.split('\n'));
});

test('空行、标签尖括号和行数上限都安全处理', () => {
  const source = ['<script>alert(1)</script>', '', 'const a = 0;', 'const b = 1;'].join('\n');
  const lines = highlightJavaScript(source, { maxLines: 3 });
  assert.equal(lines.length, 3);
  assert.deepEqual(joined(lines), source.split('\n').slice(0, 3));
  assert.equal(lines[1][0].text, '');
  assert.equal(lines[0].some(token => token.type === 'comment'), false);
  assert.equal(tokenClassName('keyword'), 'tok-keyword');
  assert.equal(tokenClassName(undefined), 'tok-plain');
});
