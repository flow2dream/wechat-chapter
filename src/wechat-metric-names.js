export const metricDefinitions = [
  { id: 'reads', label: '阅读量', names: ['阅读次数', '阅读量', '浏览量', '图文阅读次数', '图文页阅读次数', '阅读', 'read_count', 'reads', 'int_page_read_count'] },
  { id: 'readers', label: '阅读人数', names: ['阅读人数', '浏览人数', '图文阅读人数', '图文页阅读人数', 'readers', 'read_user', 'int_page_read_user'] },
  { id: 'likes', label: '点赞次数', names: ['点赞次数', '点赞数', 'like_count', 'likes'] },
  { id: 'likers', label: '点赞人数', names: ['点赞人数', '拇指赞人数', 'like_user', '点赞'] },
  { id: 'shares', label: '分享次数', names: ['分享次数', '分享转发次数', '转发次数', '分享/转发次数', '分享人次', 'share_count', 'share_times', 'forward_count', 'shares', 'share_pv'] },
  { id: 'sharers', label: '分享人数', names: ['分享人数', '分享转发人数', '转发人数', '分享/转发人数', '分享用户数', 'share_user', 'share_users', 'forward_user', 'sharers', 'share_uv'] },
  { id: 'shareUnknown', label: '分享（待核）', names: ['分享', '分享数', '转发', '转发数', '分享量', '分享转发', '分享/转发', 'share', 'forward'] },
  { id: 'favorites', label: '收藏次数', names: ['收藏次数', '收藏数', 'favorite_count', 'favorites', 'add_to_fav_count', 'collection_count'] },
  { id: 'favoriters', label: '收藏人数', names: ['收藏人数', '微信收藏人数', 'favorite_user', 'add_to_fav_user', 'collection_user', '收藏'] },
];

export function createWechatMetricParser(definitions) {
  const labels = new Map();
  for (const { id, names, label } of definitions) {
    for (const name of names) labels.set(name, id === 'shareUnknown' ? '分享' : label);
  }
  for (const [name, aliases] of [
    ['阅读量', ['浏览', '浏览次数', 'read', 'view', 'eye', 'view_count', 'read_pv']],
    ['阅读人数', ['read_uv', 'read_users']],
    ['阅读原文人数', ['阅读原文', '原文页阅读人数', 'ori_page_read_user']],
    ['阅读原文次数', ['原文页阅读次数', 'ori_page_read_count']],
    ['点赞人数', ['拇指赞', 'like', 'thumb', 'thumb_up']],
    ['在看人数', ['在看', '爱心赞', 'wow', 'inread', 'in_read', 'zaikan', 'wow_user', 'inread_user']],
    ['在看次数', ['wow_count', 'inread_count']],
    ['收藏人数', ['favorite', 'collect', 'collection', 'add_to_fav']],
    ['留言人数', ['评论人数', '留言', '评论', 'comment', 'comment_user']],
    ['留言次数', ['评论次数', 'comment_count']],
    ['送达人数', ['送达', 'send', 'send_user', 'target_user']],
  ]) {
    for (const alias of [name, ...aliases]) labels.set(alias, name);
  }

  const excluded = /分享后|转发后|带来|来源|渠道|分享给|分享到|转发给|转发到|朋友圈|好友|朋友|群聊|会话|好友圈|占比|比例|率|[%％]|(?:^|[^a-z])(?:scene|source|channel|friend|timeline|chat|group|session|percent|rate|ratio)(?:$|[^a-z])/i;
  const unitOf = name => /人数$/.test(name) ? '人' : /次数$|阅读量$/.test(name) ? '次' : 'count';
  const withUnit = (name, unit) => {
    if (!name || !unit || unit === '个') return name;
    if (name === '分享') return unit === '人' ? '分享人数' : '分享次数';
    return unitOf(name) === unit ? name : '';
  };
  const clean = value => String(value ?? '').trim().replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()
    .replace(/^(?:aria-label|title)=["'](.*)["']$/, '$1').replace(/-+/g, '_').replace(/／/g, '/');
  function inferWechatMetricName(value) {
    const text = clean(value);
    if (excluded.test(text)) return '';
    const compact = text.replace(/\s+/g, '').replace(/^累计/, '');
    const amount = compact.match(/[：:]?\d[\d,.，]*[万亿]?([人次个])?$/);
    const label = amount ? compact.slice(0, amount.index) : compact;
    const unit = label.match(/[（(]([人次个])数?[）)]$/);
    const key = (unit ? label.slice(0, unit.index) : label)
      .replace(/^[#.]?(?:[a-z0-9_]+_)?(?:icon|stat|metric)_+(?:(?:appmsg|article|news)_+)?/, '');
    return withUnit(withUnit(labels.get(key) || '', unit?.[1]), amount?.[1]);
  }

  function parseWechatMetric(label, input, preserveName = false) {
    const match = /^(\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.(\d+))?\s*(万|亿)?\s*(人|次|个)?$/.exec(String(input ?? '').trim());
    if (!match) return null;
    const [, integer, fraction = '', scale, unit] = match;
    const places = scale === '亿' ? 8 : scale === '万' ? 4 : 0;
    if (/[1-9]/.test(fraction.slice(places))) return null;
    const value = Number(integer.replace(/[,，]/g, '') + fraction.slice(0, places).padEnd(places, '0'));
    if (!Number.isSafeInteger(value)) return null;
    const inferred = inferWechatMetricName(label);
    const resolved = withUnit(inferred, unit);
    if (!resolved) return null;
    const original = clean(label).replace(/\s+/g, '');
    const name = preserveName && labels.get(original) === resolved ? original : resolved;
    return { name, value, unit: unitOf(resolved), ...(/^累计/.test(original) && { period: null }) };
  }

  function parseWechatCardMetric(attributes, icons, input) {
    if ([...attributes, ...icons].some(text => excluded.test(text))) return null;
    const resolve = hints => {
      const names = new Set(hints.map(inferWechatMetricName).filter(Boolean));
      if (names.has('分享次数') || names.has('分享人数')) names.delete('分享');
      return names;
    };
    const explicit = resolve(attributes);
    if (explicit.size > 1) return null;
    const [name] = explicit;
    let label = name;
    if (!name || name === '分享') {
      const fallback = resolve(icons);
      if (fallback.size > 1) return null;
      const [icon] = fallback;
      if (name && icon && !icon.startsWith('分享')) return null;
      label = icon || name;
    }
    const cumulative = attributes.some(attribute => /^\s*累计/.test(attribute) && inferWechatMetricName(attribute));
    return parseWechatMetric(cumulative ? '累计' + label : label, input);
  }
  return { inferWechatMetricName, parseWechatMetric, parseWechatCardMetric };
}

export const { inferWechatMetricName, parseWechatMetric } = createWechatMetricParser(metricDefinitions);
