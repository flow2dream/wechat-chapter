import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSubtitleBlocks, parsePlainTranscript, detectTranscriptKind, transcriptToDraft } from './transcript-import.js';

const srt = [
  '1',
  '00:00:01,000 --> 00:00:04,200',
  '大家好，今天讲一下我们做客户端性能优化的过程',
  '',
  '2',
  '00:00:04,800 --> 00:00:09,500',
  '先说结论：我们启动耗时从三秒二降到一秒一',
  '',
  '3',
  '00:00:09,600 --> 00:00:14,000',
  '做法分三步，先测基线，再砍依赖，最后做缓存',
  '',
  '4',
  '00:00:18,000 --> 00:00:22,300',
  '中间踩的最大的坑是图标字体库，占了八百毫秒',
  '',
  '5',
  '00:00:22,400 --> 00:00:26,000',
  '换成按需加载之后，冷启动直接掉到一秒一',
].join('\n');

const vtt = ['WEBVTT', '', '00:01.000 --> 00:03.000', '第一段内容', '', '00:04.000 --> 00:06.000', '第二段内容'].join('\n');

const plain = [
  '这次分享讲三块内容。',
  '第一块是为什么做这件事，起因是二季度用户流失问卷里有 38% 的人提到加载慢。',
  '',
  '第二块是具体做了什么。我们把主进程拆成了三个阶段，分别压测。',
  '',
  '第三块是效果和教训。改版后崩溃率没有变化，但低端机型的启动中位数降了 40%。',
].join('\n');

test('parseSubtitleBlocks reads SRT cues with start/end', () => {
  const cues = parseSubtitleBlocks(srt);
  assert.equal(cues.length, 5);
  assert.equal(cues[0].start, 1);
  assert.equal(cues[1].end, 9.5);
  assert.match(cues[0].text, /性能优化/);
});

test('parseSubtitleBlocks reads WebVVT cues too', () => {
  const cues = parseSubtitleBlocks(vtt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 1);
  assert.equal(cues[1].text, '第二段内容');
});

test('parseSubtitleBlocks returns null for plain text', () => {
  assert.equal(parseSubtitleBlocks(plain), null);
});

test('parsePlainTranscript merges short lines and keeps paragraphs', () => {
  const lines = parsePlainTranscript(plain);
  assert.ok(lines.length >= 2);
  // 过短的行（如「这次分享讲三块内容。」单独成段太碎）会被合并进相邻段
  assert.ok(lines.every(line => line.length >= 30));
  assert.ok(lines.some(line => line.includes('三块内容') && line.includes('第一块')));
});

test('detectTranscriptKind separates subtitles from plain transcripts', () => {
  assert.equal(detectTranscriptKind(srt), 'subtitle');
  assert.equal(detectTranscriptKind(vtt), 'subtitle');
  assert.equal(detectTranscriptKind(plain), 'plain');
  assert.throws(() => detectTranscriptKind(''), /请粘贴/);
  assert.throws(() => detectTranscriptKind('x'.repeat(200_001)), /过长/);
});

test('transcriptToDraft builds a subtitle draft with duration and structured sections', () => {
  const draft = transcriptToDraft({ source: srt });
  assert.equal(draft.kind, 'subtitle');
  // 相邻 cue 停顿 <2.5s 且段落未超长就合并：cues 1-3 一段、cues 4-5 一段（18s 处停顿断段）。
  assert.equal(draft.paragraphCount, 2);
  assert.match(draft.title, /口述整理/);
  assert.ok(draft.content.includes('来源：字幕导入'));
  assert.match(draft.durationLabel, /约 \d+ 分/);
  // 正文含 Markdown 标题结构
  assert.match(draft.content, /^# /m);
});

test('transcriptToDraft builds plain transcript draft', () => {
  const draft = transcriptToDraft({ source: plain, title: '季度复盘' });
  assert.equal(draft.kind, 'plain');
  assert.equal(draft.title, '季度复盘');
  assert.ok(draft.content.includes('来源：讲稿整理'));
  assert.ok(draft.content.includes('38%'));
});

test('merged cues get punctuation so sentences do not run together', () => {
  const draft = transcriptToDraft({ source: srt });
  // cues 1-3 合并为一段，cue 之间补了句号
  assert.match(draft.content, /性能优化的过程。先说结论/);
  // 标题只取第一句，不把整段拼进标题
  assert.ok(draft.title.length <= 64);
  assert.ok(!draft.title.includes('先说结论'));
});

test('long transcripts get section headers every few paragraphs', () => {
  const longPlain = Array.from({ length: 9 }, (_item, index) =>
    `第${index + 1}个要点是关于压测数据的第${index + 1}部分说明，我们记录了完整的基线指标和变更对比。`).join('\n\n');
  const draft = transcriptToDraft({ source: longPlain, title: '长讲稿' });
  const headers = draft.content.match(/## 第 \d+ 部分/g) ?? [];
  assert.ok(headers.length >= 2, `expected section headers, got ${headers.length}`);
});

test('draft fields respect article constraints', () => {
  const draft = transcriptToDraft({ source: srt, title: 'x'.repeat(80) });
  assert.ok(draft.title.length <= 64);
  assert.ok(draft.digest.length <= 120);
  assert.ok(draft.content.length > 0);
});

test('invalid input throws clear errors', () => {
  assert.throws(() => transcriptToDraft({ source: '' }), /请粘贴/);
  assert.throws(() => transcriptToDraft({ source: '   \n  ' }), /请粘贴/);
});

test('subtitle without parsable cues fails loudly', () => {
  assert.throws(() => transcriptToDraft({ source: 'a --> b\nnot a cue' }), /时间轴/);
});
