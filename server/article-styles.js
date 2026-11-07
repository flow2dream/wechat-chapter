export const articleStyles = [
 {id:'clean',name:'简洁阅读',color:'#28765e',background:'#f3f8f4',description:'清晰分段、轻量标题，适合观点与分享',structure:'自然开篇、论述、实用结尾；小标题按内容需要安排。'},
 {id:'magazine',name:'杂志图文',color:'#a6553d',background:'#fcf3eb',description:'大图、引言与充足留白',structure:'用简短引言进入主题，以图文章节推进；适合放入封面与章节插图。'},
 {id:'tutorial',name:'实操教程',color:'#3267a8',background:'#eef5fc',description:'编号步骤、提示框与截图说明',structure:'明确目标、前置条件、编号步骤和常见问题；适当使用代码块与提示引用。'},
 {id:'analysis',name:'深度分析',color:'#61558b',background:'#f4f1fa',description:'观点摘要、证据引用与对比表格',structure:'区分结论、证据和不确定性；仅在资料支持时使用对比表格，不编造数字。'},
 {id:'news',name:'资讯解读',color:'#a27624',background:'#fbf7e9',description:'事件背景、关键变化与影响解读',structure:'依次说明已知信息、背景、变化和影响；明确来源，区分事实与推测。'},
 {id:'story',name:'故事随笔',color:'#6e7660',background:'#f7f7ef',description:'柔和正文、场景图片与自然叙述',structure:'以连贯自然段展开，少用小标题，保留真实作者声音，不虚构个人经历。'},
];
export const getArticleStyle=id=>articleStyles.find(style=>style.id===id)||articleStyles[0];
export const styleSample = `一篇好文章，让阅读顺畅发生。\n\n## 从一个具体问题开始\n\n先说清楚读者想解决什么，再给出可执行的办法。**重点信息**值得突出，留白也同样重要。\n\n> 提示：这里展示引用与提醒的排版，不是生成的正式内容。\n\n### 实践步骤\n\n1. 明确目标与已有资料。\n2. 用一个小例子验证方法。\n3. 根据结果调整下一步。\n\n| 内容 | 表达方式 |\n| --- | --- |\n| 方法 | 用步骤说明 |\n| 比较 | 用表格呈现 |\n\n---\n\n把想法整理成清楚的文字，留下自己的判断。`;
