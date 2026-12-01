/**
 * 本机写稿 Skill 包：从仓库 skills/ 目录读取，供设置页引导与 Agent 下载。
 * 与 Cursor 本地 .cursor/skills/ 分离；产品内以 skills/<name>/SKILL.md 为准。
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';

const SAFE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

export function resolveSkillsRoot(rootDir) {
  return resolve(rootDir, 'skills');
}

function readText(path) {
  return readFileSync(path, 'utf8');
}

function parseFrontmatter(markdown) {
  const match = String(markdown || '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { name: '', description: '', body: String(markdown || '') };
  const block = match[1];
  const name = block.match(/^name:\s*(.+)$/m)?.[1]?.trim() || '';
  let description = '';
  const folded = block.match(/^description:\s*>-\s*\n((?:[ \t]+.+\n?)+)/m);
  if (folded) {
    description = folded[1].split('\n').map(line => line.trim()).filter(Boolean).join(' ');
  } else {
    description = block.match(/^description:\s*(.+)$/m)?.[1]?.trim() || '';
  }
  return { name, description, body: String(markdown || '').slice(match[0].length) };
}

function listReferenceFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(name => name.endsWith('.md'))
    .sort()
    .map(name => {
      const path = join(dir, name);
      return {
        name,
        path: `references/${name}`,
        bytes: statSync(path).size,
        content: readText(path),
      };
    });
}

export function listSkills(rootDir) {
  const skillsRoot = resolveSkillsRoot(rootDir);
  if (!existsSync(skillsRoot)) return [];
  return readdirSync(skillsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && SAFE_NAME.test(entry.name))
    .map(entry => {
      const skill = getSkill(rootDir, entry.name);
      if (!skill) return null;
      return {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        path: skill.path,
        files: skill.files.map(file => ({ name: file.name, path: file.path, bytes: file.bytes })),
        guide: skill.guide,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function getSkill(rootDir, skillId) {
  const id = String(skillId || '').trim();
  if (!SAFE_NAME.test(id)) return null;
  const skillDir = join(resolveSkillsRoot(rootDir), id);
  const skillPath = join(skillDir, 'SKILL.md');
  if (!existsSync(skillPath)) return null;
  const markdown = readText(skillPath);
  const meta = parseFrontmatter(markdown);
  const references = listReferenceFiles(join(skillDir, 'references'));
  const files = [
    { name: 'SKILL.md', path: 'SKILL.md', bytes: Buffer.byteLength(markdown), content: markdown },
    ...references,
  ];
  const guide = buildGuide({ id, name: meta.name || id, description: meta.description });
  return {
    id,
    name: meta.name || id,
    description: meta.description,
    path: `skills/${id}`,
    skillMarkdown: markdown,
    body: meta.body,
    files,
    guide,
  };
}

function buildGuide({ id, name, description }) {
  const prompt = [
    `请严格按本仓库 skills/${id}/SKILL.md（${name}）写一篇公众号文章并 MCP 提交待审核。`,
    '要点：作者默认 BANG；热搜以微博+抖音为主；时效优先半小时内、可接受 24 小时内；封面必填；无半小时热点时先列 3 个 24h 候选让我选，不要硬写。',
  ].join('');
  return {
    title: '按写稿 Skill 使用 Agent',
    summary: description || `使用 ${name} 完成选题、正文、配图与待审核投稿。`,
    steps: [
      '确认已连接 wechat-data MCP（本页可复制地址或 stdio 配置）。',
      `让 Agent 读取 skills/${id}/SKILL.md 与 references/（或打开本页「查看完整 Skill」）。`,
      '复制下方提示词发给 Agent，或口头说明「按 wechat-article skill 写稿」。',
      'Agent 提交后到「待审核」预览；确认后再写入公众号草稿箱。',
    ],
    prompt,
    rules: [
      '作者默认 BANG',
      '热搜以微博、抖音为主，其他为辅',
      '时效：优先 ≤30 分钟，可接受 ≤24 小时',
      '封面必填；配图可 AI 生成或从来源取图',
      '无半小时热点时先请你点选，不硬写',
    ],
  };
}
