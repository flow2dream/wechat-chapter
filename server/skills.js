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
      evolution: `${root}/download/references/evolution.md`,
    },
  };
}

function newestMtimeMs(paths) {
  let newest = 0;
  for (const path of paths) {
    if (!existsSync(path)) continue;
    newest = Math.max(newest, statSync(path).mtimeMs || 0);
  }
  return newest;
}

export function getSkillRevision(rootDir, skillId) {
  const id = String(skillId || '').trim();
  if (!SAFE_NAME.test(id)) return '';
  const skillDir = join(resolveSkillsRoot(rootDir), id);
  const skillPath = join(skillDir, 'SKILL.md');
  if (!existsSync(skillPath)) return '';
  const refsDir = join(skillDir, 'references');
  const refPaths = existsSync(refsDir)
    ? readdirSync(refsDir).filter(name => name.endsWith('.md') && SAFE_FILE.test(name)).map(name => join(refsDir, name))
    : [];
  const stamp = newestMtimeMs([skillPath, ...refPaths]);
  return stamp ? new Date(stamp).toISOString() : '';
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
        revision: skill.revision,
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
  const revision = getSkillRevision(rootDir, id);
  return {
    id,
    name: meta.name || id,
    description: meta.description,
    path: `skills/${id}`,
    revision,
    updatedAt: revision || null,
    skillMarkdown: markdown,
    body: meta.body,
    files,
    downloads,
    guide,
  };
}

/** MCP / 按需读取：省略 path 时返回元信息 + SKILL.md；指定 path 时只返回该文件。 */
export function getSkillForAgent(rootDir, skillId, { path: relativePath = '', publicBase = '' } = {}) {
  const skill = getSkill(rootDir, skillId, { publicBase });
  if (!skill) return null;
  const rel = String(relativePath || '').trim().replace(/^\/+/, '');
  if (!rel || rel === 'SKILL.md') {
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      revision: skill.revision,
      updatedAt: skill.updatedAt,
      path: 'SKILL.md',
      content: skill.skillMarkdown,
      body: skill.body,
      files: skill.files.map(file => ({ name: file.name, path: file.path, bytes: file.bytes })),
      downloads: skill.downloads,
      message: '已返回线上最新 SKILL.md。需要 references 时再调用并传 path=references/xxx.md。拉取失败请停止写稿。',
    };
  }
  const file = readSkillFile(rootDir, skillId, rel);
  if (!file) return null;
  return {
    id: skill.id,
    name: skill.name,
    revision: skill.revision,
    updatedAt: skill.updatedAt,
    path: rel,
    content: file.buffer.toString('utf8'),
    bytes: file.buffer.length,
    message: `已返回 ${rel}。`,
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
  const prompt = [
    '写稿前必须先经 MCP 拉取最新约定（不必本机安装 skills 包）：',
    `1. wechat_get_skill  skillId=${id}  （默认返回 SKILL.md + revision）`,
    '2. 需要细则再传 path=references/evolution.md | examples.md | sources.md | voice.md',
    '3. 拉取失败则停止写稿，等 MCP 恢复后再继续',
    '4. 然后按拉取到的 SKILL.md 执行 §0 起全流程，经 wechat_* 提交待审核',
    `可选下载备份：${downloads.bundleUrl}`,
  ].join('\n');
  return {
    title: '写稿 Skill',
    summary: description || name,
    steps: [],
    prompt,
    downloads,
    rules: [
      '不依赖本机 skills/ 落盘；以 MCP wechat_get_skill 返回为准',
      '先读 SKILL.md，按需再读 references，控制上下文体积',
      'rationale 中记录本次 revision / updatedAt',
    ],
  };
}

export function isPublicSkillRequest(request) {
  const method = String(request.method || '').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  const path = String(request.path || '');
  return path === '/api/skills' || path.startsWith('/api/skills/');
}
