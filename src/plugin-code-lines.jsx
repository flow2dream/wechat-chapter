import React, { useMemo } from 'react';
import { highlightJavaScript, tokenClassName } from './plugin-syntax.js';

/** 插件源码查看器与应用内开发指南共用的只读代码视图。 */
export function CodeLines({ code, startLine = 1 }) {
  const lines = useMemo(() => highlightJavaScript(code, { maxLines: 1600 }), [code]);
  return <div className="plugin-code-lines">{lines.map((tokens, index) => <div className="plugin-code-line" key={`line-${index}`}><span>{startLine + index}</span><code>{tokens.map((token, tokenIndex) => <span className={tokenClassName(token.type)} key={`token-${index}-${tokenIndex}`}>{token.text || '\u00a0'}</span>)}</code></div>)}</div>;
}
