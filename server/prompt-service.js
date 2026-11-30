import { defaultPrompts, promptStage, promptStages } from './prompt-catalog.js';

const keyPrefix = 'prompt:';
const variablePattern = /{{\s*([A-Za-z][A-Za-z0-9_.]*)\s*}}/g;
const maxLength = 20_000;

function getPath(input, path) {
  return path.split('.').reduce((value, key) => value?.[key], input);
}

export function validatePrompt(stage, value) {
  const definition = promptStage(stage);
  if (!definition) throw new Error(`提示词阶段不存在：${stage}`);
  const text = String(value ?? '').trim();
  if (!text) throw new Error('提示词不能为空');
  if (text.length > maxLength) throw new Error(`提示词不能超过 ${maxLength} 字符`);
  const allowed = new Set(definition.variables);
  const variables = [...text.matchAll(variablePattern)].map(match => match[1]);
  const unknown = variables.filter(variable => !allowed.has(variable) && !allowed.has(variable.split('.')[0]));
  if (unknown.length) throw new Error(`提示词包含未声明变量：${[...new Set(unknown)].join('、')}`);
  return { text, variables: [...new Set(variables)] };
}

export function resolvePrompt(stage, input = {}, store = null) {
  const definition = promptStage(stage);
  if (!definition) throw new Error(`提示词阶段不存在：${stage}`);
  const saved = store?.getSetting?.(`${keyPrefix}${stage}`, null);
  const candidate = saved?.text ?? saved ?? defaultPrompts[stage];
  let validated;
  try { validated = validatePrompt(stage, candidate); } catch { validated = validatePrompt(stage, defaultPrompts[stage]); }
  const missing = [];
  const text = validated.text.replace(variablePattern, (whole, path) => {
    const value = getPath(input, path);
    if (value === undefined || value === null || value === '') { missing.push(path); return ''; }
    return typeof value === 'string' ? value : JSON.stringify(value);
  });
  return { stage, text, version: saved?.version ?? 1, custom: Boolean(saved), missing, definition };
}

export function listPrompts(store = null) {
  return Object.values(promptStages).map(definition => {
    const saved = store?.getSetting?.(`${keyPrefix}${definition.id}`, null);
    const checked = saved ? validatePrompt(definition.id, saved.text ?? saved) : null;
    return { ...definition, text: checked?.text ?? defaultPrompts[definition.id], defaultText: defaultPrompts[definition.id], custom: Boolean(saved), version: saved?.version ?? 0, updatedAt: saved?.updatedAt ?? null };
  });
}

export function savePrompt(stage, text, store) {
  const checked = validatePrompt(stage, text);
  const previous = store?.getSetting?.(`${keyPrefix}${stage}`, null);
  const record = { text: checked.text, variables: checked.variables, version: Number(previous?.version ?? 0) + 1, updatedAt: new Date().toISOString() };
  store.saveSetting(`${keyPrefix}${stage}`, record);
  return { ...promptStage(stage), ...record, custom: true, defaultText: defaultPrompts[stage] };
}

export function resetPrompt(stage, store) {
  const definition = promptStage(stage);
  if (!definition) throw new Error(`提示词阶段不存在：${stage}`);
  store.deleteSetting?.(`${keyPrefix}${stage}`);
  return { ...definition, text: defaultPrompts[stage], defaultText: defaultPrompts[stage], custom: false, version: 0 };
}
