export const FAVORITES_KEY = 'resourceHub.favorites.v1';

const providerNames = { baidu: '百度网盘', quark: '夸克网盘', uc: 'UC 网盘', xunlei: '迅雷', 139: '移动云盘', lanzou: '蓝奏云', ctfile: '城通网盘', other: '其他' };
export const providerName = id => Object.hasOwn(providerNames, id) ? providerNames[id] : id;

const collator = new Intl.Collator('zh-CN', { numeric: true });
const words = value => String(value ?? '').normalize('NFKC').toLowerCase().trim();
const array = value => Array.isArray(value) ? value : [];
const date = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : -Infinity;

export function filterAndSortItems(items, state = {}) {
  const terms = words(state.q ?? state.query ?? state.keyword).split(/\s+/).filter(Boolean);
  const { category = 'all', provider = 'all', status = 'all', sort = 'default' } = state;
  const result = items.filter(item => {
    if (category !== 'all' && item.category !== category) return false;
    const platforms = array(item.providers);
    if (provider === 'both' && !(platforms.includes('baidu') && platforms.includes('quark'))) return false;
    if (provider === 'other' && !platforms.some(id => id !== 'baidu' && id !== 'quark')) return false;
    if (['baidu', 'quark'].includes(provider) && !platforms.includes(provider)) return false;
    if (status === 'verified' && item.linkStatus !== 'verified') return false;
    if (status === 'has_links' && !item.hasLinks) return false;
    if (!terms.length) return true;
    const haystack = words([item.title, item.summary, item.subcategory, ...array(item.tags), ...array(item.sourceNames)].join(' '));
    return terms.every(term => haystack.includes(term));
  });
  if (sort === 'default') return result;
  return result.sort((a, b) => {
    const order = sort === 'title' ? collator.compare(a.title, b.title) : date(b.sortAt) - date(a.sortAt);
    return order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}

export function safeExternalUrl(url) {
  if (typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

export function formatCopyText(record, mode = 'all') {
  if (mode === 'title') return record.title ?? '';
  if (mode === 'body') return record.body ?? '';
  const provider = mode.startsWith('provider:') ? mode.slice(9) : null;
  const links = array(record.links).flatMap(link => {
    const url = safeExternalUrl(link.url);
    if (!url || (provider && provider !== link.provider && provider !== providerName(link.provider))) return [];
    return [providerName(link.provider) + ' ' + url + (link.code ? '\n提取码 ' + link.code : '')];
  });
  if (provider || mode === 'links') return links.join('\n\n');
  return [record.title, record.body, ...links].filter(Boolean).join('\n\n');
}

export function resolveDetailRecord(bucketData, idOrAlias) {
  const records = bucketData?.records ?? {};
  if (Object.hasOwn(records, idOrAlias)) return records[idOrAlias];
  return Object.values(records).find(record => array(record.idAliases).includes(idOrAlias)) ?? null;
}

function snapshot(card) {
  const { id, title, category, subcategory, tags, summary, cover, sortAt, providers,
    linkStatus, hasLinks, sourceNames, detailBucket, idAliases } = card;
  return { id, title, category, subcategory, tags, summary, cover, sortAt, providers,
    linkStatus, hasLinks, sourceNames, detailBucket, idAliases };
}

export function normalizeFavorites(rawJson) {
  try {
    const parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    if (parsed?.version !== 1 || !Array.isArray(parsed.items)) return new Map();
    return new Map(parsed.items.filter(card => typeof card?.id === 'string' && card.id &&
      typeof card.title === 'string').map(card => [card.id, snapshot(card)]));
  } catch {
    return new Map();
  }
}

export function toggleFavoriteSnapshot(favoritesMap, card) {
  const next = new Map(favoritesMap);
  const matches = new Set([card.id, ...array(card.idAliases)]);
  let removed = false;
  for (const [id, saved] of next) {
    if ([id, ...array(saved.idAliases)].some(alias => matches.has(alias))) {
      next.delete(id);
      removed = true;
    }
  }
  if (!removed) next.set(card.id, snapshot(card));
  return next;
}

const pick = (value, choices) => choices.includes(value) ? value : choices[0];

export function parseHashRoute(hash = '') {
  const [path, query] = hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(query);
  const category = /^\/c\/([a-z0-9-]+)$/.exec(path)?.[1] ?? 'all';
  const page = Number(params.get('page'));
  return {
    view: path === '/favorites' ? 'favorites' : 'catalog',
    category: path === '/favorites' ? (/^[a-z0-9-]+$/.test(params.get('category') ?? '') ? params.get('category') : 'all') : category,
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    q: params.get('q')?.trim() ?? '',
    provider: pick(params.get('provider'), ['all', 'baidu', 'quark', 'both', 'other']),
    status: pick(params.get('status'), ['all', 'verified', 'has_links']),
    sort: pick(params.get('sort'), ['default', 'newest', 'title']),
  };
}

export function buildHashRoute(state = {}) {
  const category = /^[a-z0-9-]+$/.test(state.category ?? '') ? state.category : 'all';
  const favorites = state.view === 'favorites';
  const path = favorites ? '/favorites' : category === 'all' ? '/' : '/c/' + category;
  const params = new URLSearchParams();
  if (favorites && category !== 'all') params.set('category', category);
  if (Number.isSafeInteger(state.page) && state.page > 1) params.set('page', state.page);
  if (state.q?.trim()) params.set('q', state.q.trim());
  for (const [key, fallback] of [['provider', 'all'], ['status', 'all'], ['sort', 'default']]) {
    if (state[key] && state[key] !== fallback) params.set(key, state[key]);
  }
  return '#' + path + (params.size ? '?' + params : '');
}
