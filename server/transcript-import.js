/**
 * 字幕 / 讲稿导入：把 SRT、WebVTT 字幕或纯文本讲稿整理成公众号文章草稿。
 *
 * 对标 AI-Media2Doc 的「音视频转公众号文章」入口；本项目不做本地音视频转写，
 * 转写产物（字幕文件、会议记录、口述稿）由用户提供，这里负责结构化整理：
 * - SRT/VTT：剥序号与时间轴，合并相邻短句，按停顿分段。
 * - 纯文本：按换行/标点清理为自然段。
 * - 生成标题、摘要与正文 Markdown，作为普通草稿进文章库，后续仍走正常生成/审阅链路。
 */

const maxInputChars = 200_000;
const minSegmentChars = 30;   // 段落最短长度：短于它的相邻段合并
const paragraphGapSecs = 2.5;  // 字幕停顿超过该秒数视为分段

function parseTimestamp(value) {
  const match = String(value).trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/);
  if (!match) return null;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4].padEnd(3, '0')) / 1000;
}

/** SRT 与 WebVTT 共用的字幕行解析：返回 [{start, end, text}]，解析不了返回 null。 */
export function parseSubtitleBlocks(source) {
  const text = String(source ?? '').replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
  const blocks = text.split(/\n{2,}/).map(block => block.trim()).filter(Boolean);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    const timeIndex = lines.findIndex(line => line.includes('-->'));
    if (timeIndex < 0) continue;
    const [rawStart, rawEnd] = lines[timeIndex].split('-->');
    const start = parseTimestamp(rawStart);
    const end = parseTimestamp(rawEnd);
    if (start === null || end === null) continue;
    const body = lines.slice(timeIndex + 1).join(' ').trim();
    if (!body) continue;
    cues.push({ start, end, text: body });
  }
  return cues.length ? cues : null;
}

/** 纯文本讲稿：按换行与句读整理为自然段；过短的行与相邻段合并。 */
export function parsePlainTranscript(source) {
  const text = String(source ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/^\uFEFF/, '')
    .replace(/[ \t]+/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');
  if (!text) return null;
  const paragraphs = text.split(/\n+/).reduce((acc, line) => {
    const previous = acc.at(-1);
    if (previous && (line.length < minSegmentChars || previous.length < minSegmentChars)) {
      // 过短的行与上一段合并成一段（替换末段，不是追加）。
      acc[acc.length - 1] = previous.endsWith('。') ? previous + line : `${previous}。${line}`;
    } else {
      acc.push(line);
    }
    return acc;
  }, []);
  return paragraphs.filter(Boolean);
}

/** 检测导入内容的形态。 */
export function detectTranscriptKind(source) {
  const text = String(source ?? '').trim();
  if (!text) throw new Error('请粘贴字幕或讲稿内容');
  if (text.length > maxInputChars) throw new Error(`内容过长（${text.length} 字符，上限 ${maxInputChars}），请分段导入`);
  const kind = /-->/.test(text) || /^\d+\s*$/m.test(text) && text.includes(':') ? 'subtitle' : 'plain';
  return kind;
}

/**
 * 把导入内容整理成文章草稿。
 * @param {{ source: string, title?: string, author?: string }} input
 */
export function transcriptToDraft({ source, title = '', author = '稿序编辑部' } = {}) {
  const kind = detectTranscriptKind(source);
  let paragraphs = [];
  let durationLabel = '';
  if (kind === 'subtitle') {
    const cues = parseSubtitleBlocks(source);
    if (!cues) throw new Error('字幕里没有可用的时间轴行（需要「--」分隔的起止时间）');
    // 按停顿与长度分段：相邻 cue 停顿超过阈值或本段已够长就断段。
    for (const cue of cues) {
      const last = paragraphs.at(-1);
      const gap = last ? cue.start - last.end : 0;
      if (last && gap < paragraphGapSecs && last.text.length < 220) {
        // 字幕 cue 之间没有标点：补一个句号，否则合并后句子粘连、标题也不好切。
        const separator = /[。！？!?，,；;：:、]$/.test(last.text) ? '' : '。';
        last.text = `${last.text}${separator}${cue.text}`;
        last.end = cue.end;
      } else {
        paragraphs.push({ start: cue.start, end: cue.end, text: cue.text });
      }
    }
    const total = Math.round(paragraphs.at(-1).end ?? 0);
    if (total > 0) durationLabel = `约 ${Math.floor(total / 60)} 分 ${Math.round(total % 60)} 秒`;
  } else {
    const lines = parsePlainTranscript(source);
    if (!lines) throw new Error('讲稿内容为空');
    paragraphs = lines.map(text => ({ start: null, end: null, text }));
  }

  const plain = paragraphs.map(item => item.text).join('\n\n');
  const autoTitle = title.trim() || deriveTitle(paragraphs);
  const digest = `${plain.replace(/\n+/g, ' ').slice(0, 100)}…`;
  const sections = chunkSections(paragraphs);
  const content = [`# ${autoTitle}`, `> 来源：${kind === 'subtitle' ? '字幕导入' : '讲稿整理'}${durationLabel ? `（${durationLabel}）` : ''}。原文为口语材料，发布前请核对语气与事实。`, sections].join('\n\n');
  return { kind, title: autoTitle.slice(0, 64), digest: digest.slice(0, 120), content, author, paragraphCount: paragraphs.length, durationLabel };
}

/** 每隔几段插入小标题，让长口播稿有可读结构；段落少就只出正文。 */
function chunkSections(paragraphs) {
  const perSection = 4;
  const groups = [];
  for (let index = 0; index < paragraphs.length; index += perSection) groups.push(paragraphs.slice(index, index + perSection));
  if (groups.length < 2) return paragraphs.map(item => item.text).join('\n\n');
  const blocks = groups.map((group, index) => [`## 第 ${index + 1} 部分`, '', group.map(item => item.text).join('\n\n')].join('\n'));
  return blocks.join('\n\n');
}

function deriveTitle(paragraphs) {
  const first = paragraphs[0]?.text ?? '';
  // 只取第一句：口播的第一段常由多个短句拼成，整段当标题会过长且不通顺。
  const firstSentence = first.split(/[。！？!?]/)[0]?.trim() ?? '';
  const cleaned = firstSentence.replace(/^[，、。aAyY嗯呃这个那个就是那么对]+/, '').trim();
  const clipped = cleaned.length > 28 ? `${cleaned.slice(0, 27)}…` : cleaned;
  return `${clipped || '口述整理'}（口述整理）`;
}
