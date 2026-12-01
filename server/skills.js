/**
 * 本机写稿 Skill 包：从仓库 skills/ 目录读取，供设置页引导与跨电脑下载。
 * 与 Cursor 本地 .cursor/skills/ 分离；产品内以 skills/<name>/SKILL.md 为准。
 */
import { readdirSync, readFileSync, statSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const SAFE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SAFE_FILE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;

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
    .filter(name => name.endsWith('.md') && SAFE_FILE.test(name))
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

function downloadUrls(publicBase, id) {
  const base = String(publicBase || '').replace(/\/$/, '') || '';
  const root = `${base}/api/skills/${encodeURIComponent(id)}`;
  return {
    jsonUrl: root,
    skillMdUrl: `${root}/download/SKILL.md`,
    bundleUrl: `${root}/download/bundle.zip`,
    references: {
      sources: `${root}/download/references/sources.md`,
      voice: `${root}/download/references/voice.md`,
      examples: `${root}/download/references/examples.md`,
    },
  };
}

export function listSkills(rootDir, { publicBase = '' } = {}) {
  const skillsRoot = resolveSkillsRoot(rootDir);
  if (!existsSync(skillsRoot)) return [];
  return readdirSync(skillsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && SAFE_NAME.test(entry.name))
    .map(entry => {
      const skill = getSkill(rootDir, entry.name, { publicBase });
      if (!skill) return null;
      return {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        path: skill.path,
        files: skill.files.map(file => ({ name: file.name, path: file.path, bytes: file.bytes })),
        downloads: skill.downloads,
        guide: skill.guide,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function getSkill(rootDir, skillId, { publicBase = '' } = {}) {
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
  const downloads = downloadUrls(publicBase, id);
  const guide = buildGuide({
    id,
    name: meta.name || id,
    description: meta.description,
    downloads,
  });
  return {
    id,
    name: meta.name || id,
    description: meta.description,
    path: `skills/${id}`,
    skillMarkdown: markdown,
    body: meta.body,
    files,
    downloads,
    guide,
  };
}

export function readSkillFile(rootDir, skillId, relativePath) {
  const id = String(skillId || '').trim();
  if (!SAFE_NAME.test(id)) return null;
  const rel = String(relativePath || '').replace(/^\/+/, '');
  let target = '';
  if (rel === 'SKILL.md') {
    target = join(resolveSkillsRoot(rootDir), id, 'SKILL.md');
  } else {
    const match = rel.match(/^references\/([a-z0-9][a-z0-9._-]{0,127})$/i);
    if (!match) return null;
    target = join(resolveSkillsRoot(rootDir), id, 'references', match[1]);
  }
  if (!existsSync(target)) return null;
  const content = readFileSync(target);
  return {
    filename: rel.split('/').pop(),
    contentType: 'text/markdown; charset=utf-8',
    buffer: content,
  };
}

export function buildSkillBundleZip(rootDir, skillId) {
  const id = String(skillId || '').trim();
  if (!SAFE_NAME.test(id)) return null;
  const skillDir = join(resolveSkillsRoot(rootDir), id);
  if (!existsSync(join(skillDir, 'SKILL.md'))) return null;
  const tempDir = mkdtempSync(join(tmpdir(), 'wechat-skill-'));
  const zipPath = join(tempDir, `${id}.zip`);
  try {
    const result = spawnSync('zip', ['-r', '-q', zipPath, 'SKILL.md', 'references'], {
      cwd: skillDir,
      encoding: 'utf8',
    });
    if (result.status !== 0 || !existsSync(zipPath)) {
      throw new Error(result.stderr || result.error?.message || '打包 Skill 失败');
    }
    const buffer = readFileSync(zipPath);
    return {
      filename: `${id}-skill.zip`,
      contentType: 'application/zip',
      buffer,
      cleanup: () => { try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ } },
    };
  } catch (error) {
    try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  }
}

function buildGuide({ id, name, description, downloads }) {
  const skillMdUrl = downloads.skillMdUrl;
  const bundleUrl = downloads.bundleUrl;
  const jsonUrl = downloads.jsonUrl;
  const prompt = [
    `请按「${name}」写稿 Skill 写一篇公众号文章，并通过 wechat-data MCP 提交到「待审核」（不要擅自写入草稿箱/群发）。`,
    '',
    '【换电脑 / 无本地仓库时先下载 Skill】',
    `1. 下载完整说明（必读）：${skillMdUrl}`,
    `2. 下载整包 ZIP（含 references）：${bundleUrl}`,
    `3. 或查看 JSON（含全部文件正文）：${jsonUrl}`,
    `4. 解压后放到本机 Cursor 项目：.cursor/skills/${id}/ （需包含 SKILL.md 与 references/）`,
    '5. 先通读 SKILL.md，再按流程：读账号数据 → 微博+抖音热搜 → 时间戳自检 → 写正文 → 上传封面/配图 → wechat_submit_draft',
    '',
    '要点：作者默认 BANG；热搜以微博+抖音为主、其他为辅；时效优先半小时内、可接受 24 小时内；封面必填；无半小时热点时先列 3 个 24h 候选让我选，不要硬写。',
  ].join('\n');

  return {
    title: '按写稿 Skill 使用 Agent',
    summary: description || `使用 ${name} 完成选题、正文、配图与待审核投稿。`,
    steps: [
      '确认已连接 wechat-data MCP（本页可复制地址或 stdio 配置）。',
      `在其他电脑：先打开下载地址获取 Skill（SKILL.md 或 ZIP），放到 .cursor/skills/${id}/。`,
      '复制下方提示词发给 Agent；提示词里已含下载地址，换电脑也可按链接拉取。',
      'Agent 提交后到「待审核」预览；确认后再写入公众号草稿箱。',
    ],
    prompt,
    downloads,
    localPath: `.cursor/skills/${id}/`,
    rules: [
      '作者默认 BANG',
      '热搜以微博、抖音为主，其他为辅',
      '时效：优先 ≤30 分钟，可接受 ≤24 小时',
      '封面必填；配图可 AI 生成或从来源取图',
      '无半小时热点时先请你点选，不硬写',
    ],
  };
}

export function isPublicSkillRequest(request) {
  const method = String(request.method || '').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  const path = String(request.path || '');
  return path === '/api/skills' || path.startsWith('/api/skills/');
}
