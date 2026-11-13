/**
 * 轻量 JavaScript tokenizer：只负责把源码切成可着色的 token，不执行代码。
 * 插件源码查看器与编辑器覆盖层共用这份结果，避免引入编辑器依赖。
 */

const keywords = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'from',
  'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'of', 'return',
  'static', 'super', 'switch', 'this', 'throw', 'try', 'typeof', 'var', 'void',
  'while', 'with', 'yield',
]);
const literals = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);
const builtins = new Set([
  'AbortSignal', 'Array', 'Boolean', 'Buffer', 'Date', 'Error', 'JSON', 'Map', 'Math',
  'Number', 'Object', 'Promise', 'RegExp', 'Set', 'String', 'Symbol', 'URL', 'console',
  'fetch', 'parseFloat', 'parseInt', 'process', 'setTimeout', 'clearTimeout',
]);
const operatorChars = new Set('+-*/%=<>!&|^~?:'.split(''));
const punctuationChars = new Set('{}()[];, .'.split(''));
const identifierStart = /[A-Za-z_$]/;
const identifierPart = /[A-Za-z0-9_$]/;
const numberPattern = /^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/;

function pushToken(tokens, text, type = 'plain') {
  if (!text) return;
  const previous = tokens.at(-1);
  if (previous && previous.type === type) previous.text += text;
  else tokens.push({ text, type });
}

function isIdentifierStart(char) { return Boolean(char) && identifierStart.test(char); }
function isIdentifierPart(char) { return Boolean(char) && identifierPart.test(char); }

function findStringEnd(line, start, quote) {
  for (let index = start; index < line.length; index += 1) {
    if (line[index] === '\\') { index += 1; continue; }
    if (line[index] === quote) return index + 1;
  }
  return -1;
}

function classifyIdentifier(word, { nextChar, previousToken, previousWord }) {
  if (keywords.has(word)) return 'keyword';
  if (literals.has(word)) return 'literal';
  if (builtins.has(word)) return 'builtin';
  if (previousToken?.text?.trim() === '.') return 'property';
  if (['function', 'class', 'new'].includes(previousWord)) return 'function';
  if (nextChar === '(') return 'function';
  return 'plain';
}

/** 返回按行分组的 token；每个 token 为 { text, type }，拼接后与原始行完全一致。 */
export function highlightJavaScript(source = '', { maxLines = 2000 } = {}) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n').slice(0, maxLines);
  let inBlockComment = false;
  let inTemplate = false;
  return lines.map(line => {
    const tokens = [];
    let index = 0;
    let previousWord = '';
    while (index < line.length) {
      if (inBlockComment) {
        const end = line.indexOf('*/', index);
        if (end < 0) { pushToken(tokens, line.slice(index), 'comment'); index = line.length; }
        else { pushToken(tokens, line.slice(index, end + 2), 'comment'); index = end + 2; inBlockComment = false; }
        continue;
      }
      if (inTemplate) {
        const end = findStringEnd(line, index, '`');
        if (end < 0) { pushToken(tokens, line.slice(index), 'string'); index = line.length; }
        else { pushToken(tokens, line.slice(index, end), 'string'); index = end; inTemplate = false; }
        continue;
      }
      const char = line[index];
      const next = line[index + 1];
      if (char === '/' && next === '/') { pushToken(tokens, line.slice(index), 'comment'); break; }
      if (char === '/' && next === '*') {
        const end = line.indexOf('*/', index + 2);
        if (end < 0) { pushToken(tokens, line.slice(index), 'comment'); inBlockComment = true; index = line.length; }
        else { pushToken(tokens, line.slice(index, end + 2), 'comment'); index = end + 2; }
        continue;
      }
      if (char === '"' || char === "'" || char === '`') {
        const end = findStringEnd(line, index + 1, char);
        if (end < 0) {
          pushToken(tokens, line.slice(index), 'string');
          if (char === '`') inTemplate = true;
          index = line.length;
        } else {
          pushToken(tokens, line.slice(index, end), 'string');
          index = end;
        }
        continue;
      }
      if (/\d/.test(char)) {
        const match = numberPattern.exec(line.slice(index));
        if (match) { pushToken(tokens, match[0], 'number'); index += match[0].length; continue; }
      }
      if (isIdentifierStart(char)) {
        let end = index + 1;
        while (end < line.length && isIdentifierPart(line[end])) end += 1;
        const word = line.slice(index, end);
        let lookahead = end;
        while (lookahead < line.length && /\s/.test(line[lookahead])) lookahead += 1;
        const type = classifyIdentifier(word, {
          nextChar: line[lookahead],
          previousToken: tokens.at(-1),
          previousWord,
        });
        pushToken(tokens, word, type);
        previousWord = word;
        index = end;
        continue;
      }
      if (/\s/.test(char)) { pushToken(tokens, char, 'plain'); index += 1; continue; }
      if (operatorChars.has(char)) {
        let end = index + 1;
        while (end < line.length && operatorChars.has(line[end])) end += 1;
        pushToken(tokens, line.slice(index, end), 'operator');
        index = end;
        previousWord = '';
        continue;
      }
      if (punctuationChars.has(char)) {
        pushToken(tokens, char, 'punctuation');
        index += 1;
        previousWord = '';
        continue;
      }
      pushToken(tokens, char, 'plain');
      index += 1;
    }
    if (!tokens.length) tokens.push({ text: '', type: 'plain' });
    return tokens;
  });
}

export function tokenClassName(type) { return `tok-${type || 'plain'}`; }
