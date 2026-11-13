import React from 'react';
import { Activity, BookOpenText, Braces, CircleHelp, Code2, FileText, Layers3, Play, Puzzle, ShieldCheck, Sparkles } from 'lucide-react';
import { CodeLines } from './plugin-code-lines.jsx';
import {
  PLUGIN_GUIDE_CODE, PLUGIN_GUIDE_NAV, PLUGIN_GUIDE_SECTIONS, PLUGIN_GUIDE_TABLES,
} from './plugin-guide-data.js';

const sectionIcons = {
  start: Sparkles, contract: Braces, capabilities: Layers3, context: Activity,
  builtin: Puzzle, custom: Code2, agent: Play, api: FileText, testing: ShieldCheck,
};

function Table({ table }) {
  const value = PLUGIN_GUIDE_TABLES[table];
  if (!value) return null;
  return <div className="plugin-guide-table-wrap"><table className="plugin-guide-table">
    <thead><tr>{value.columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
    <tbody>{value.rows.map((row, rowIndex) => <tr key={`${table}-${rowIndex}`}>{row.map((cell, cellIndex) => <td key={`${table}-${rowIndex}-${cellIndex}`}>{cell}</td>)}</tr>)}</tbody>
  </table></div>;
}

function Block({ block }) {
  if (block.type === 'paragraph') return <p className="plugin-guide-text">{block.text}</p>;
  if (block.type === 'list') return <ul className="plugin-guide-list">{block.items.map((item, index) => <li key={index}>{item}</li>)}</ul>;
  if (block.type === 'steps') return <ol className="plugin-guide-steps">{block.items.map((item, index) => <li key={index}><span>{String(index + 1).padStart(2, '0')}</span><p>{item}</p></li>)}</ol>;
  if (block.type === 'cards') return <div className="plugin-guide-cards">{block.items.map((item, index) => <article className="plugin-guide-card" key={index}><span className="plugin-guide-badge">{item.tag}</span><h3>{item.title}</h3><p>{item.text}</p></article>)}</div>;
  if (block.type === 'flow') return <div className="plugin-guide-flow">{block.items.map((item, index) => <React.Fragment key={index}><span>{item}</span>{index < block.items.length - 1 && <i aria-hidden="true">→</i>}</React.Fragment>)}</div>;
  if (block.type === 'table') return <div className="plugin-guide-block"><div className="plugin-guide-block-label">{block.caption}</div><Table table={block.table} /></div>;
  if (block.type === 'code') return <div className="plugin-guide-block"><div className="plugin-guide-block-label">{block.caption}</div><CodeLines code={PLUGIN_GUIDE_CODE[block.code] || ''} /></div>;
  if (block.type === 'note') return <aside className={`plugin-guide-note ${block.tone === 'warning' ? 'warning' : ''}`}><ShieldCheck size={17} /><div><strong>{block.title}</strong><p>{block.text}</p></div></aside>;
  return null;
}

function scrollToSection(id) {
  document.getElementById(`guide-${id}`)?.scrollIntoView({ behavior: 'auto', block: 'start' });
}

export default function PluginGuidePage() {
  return <div className="plugin-guide" aria-label="插件开发指南">
    <header className="plugin-guide-hero">
      <div className="eyebrow">PLUGIN DEVELOPMENT</div>
      <h1><BookOpenText size={26} />插件开发指南</h1>
      <p>从 manifest 契约到 Agent 能力槽位，一次看懂稿序的三种扩展方式：内置可信插件、应用内自定义插件，以及按能力接入工作流的插件。</p>
      <div className="plugin-guide-hero-meta"><span><Puzzle size={14} />插件中心</span><span><Code2 size={14} />本机 API</span><span><CircleHelp size={14} />静态文档 · 不执行示例</span></div>
    </header>
    <div className="plugin-guide-layout">
      <nav className="plugin-guide-nav" aria-label="开发指南目录">
        <strong>目录</strong>
        {PLUGIN_GUIDE_NAV.map((item, index) => <button type="button" className="plugin-guide-nav-link" data-guide-nav={item.id} aria-label={`跳转到${item.label}`} key={item.id} onClick={() => scrollToSection(item.id)}><span>{String(index + 1).padStart(2, '0')}</span>{item.label}</button>)}
      </nav>
      <main className="plugin-guide-main">
        {PLUGIN_GUIDE_SECTIONS.map(section => {
          const Icon = sectionIcons[section.id] || Code2;
          return <section className="plugin-guide-section" id={`guide-${section.id}`} data-guide-section={section.id} key={section.id}>
            <div className="plugin-guide-section-head"><div className="plugin-guide-section-icon"><Icon size={18} /></div><div><div className="eyebrow">{section.eyebrow}</div><h2>{section.title}</h2><p>{section.lead}</p></div></div>
            <div className="plugin-guide-blocks">{section.blocks.map((block, index) => <Block block={block} key={`${section.id}-${index}`} />)}</div>
          </section>;
        })}
      </main>
    </div>
  </div>;
}
