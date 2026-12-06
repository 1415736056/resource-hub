import {
  FAVORITES_KEY, buildHashRoute, filterAndSortItems, formatCopyText, normalizeFavorites,
  parseHashRoute, providerName, resolveDetailRecord, safeExternalUrl, toggleFavoriteSnapshot,
} from './logic.mjs';

const byId = id => document.getElementById(id);
const grid = byId('cards');
const result = byId('result');
const more = byId('more');
const pagination = byId('pagination');
const retry = byId('retry');
const query = byId('query');
const detail = byId('detail');
const preview = byId('preview');
const filters = ['category', 'provider', 'status', 'sort'];
const statusLabels = { verified: '已核验', unknown: '待复核 / 历史', dead: '已失效' };
const coverPath = /^assets\/[a-f0-9]{24}\.webp$/;
const bucketPath = /^data\/details\/[a-z0-9-]+\/bucket-\d{4,}\.json$/;

let meta;
let state = parseHashRoute(location.hash);
let request;
let detailRequest = 0;
let lastPage = 1;
let inputTimer;
let toastTimer;
let composing = false;
let favorites = new Map();
const searchCache = new Map();
const detailCache = new Map();
const dialogTriggers = new WeakMap();
try {
  favorites = normalizeFavorites(localStorage.getItem(FAVORITES_KEY));
} catch {
  // Storage can be unavailable in private or restricted contexts.
}

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function button(label, action, className) {
  const node = element('button', label, className);
  node.type = 'button';
  node.addEventListener('click', () => action(node));
  return node;
}

function toast(message) {
  const target = (preview.open ? preview.querySelector('.dialog-toast') : detail.open ? detail.querySelector('.dialog-toast') : byId('toast'));
  clearTimeout(toastTimer);
  for (const node of document.querySelectorAll('.dialog-toast, #toast')) node.textContent = '';
  target.textContent = message;
  toastTimer = setTimeout(() => { target.textContent = ''; }, 2800);
}

async function fetchJson(path, signal) {
  const response = await fetch('./' + path, { signal });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

function cardCover(path, label) {
  const frame = element('div', '暂无封面', 'cover');
  if (!coverPath.test(path ?? '')) return frame;
  const img = element('img');
  img.src = './' + path;
  img.alt = label;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.addEventListener('error', () => img.remove(), { once: true });
  frame.append(img);
  return frame;
}

function badge(status, hasLinks = true) {
  const known = Object.hasOwn(statusLabels, status) ? status : 'unknown';
  return element('span', hasLinks ? statusLabels[known] : '无链接', 'badge' + (hasLinks ? ' ' + known : ''));
}

async function copy(text) {
  if (!text) return toast('暂无可复制内容');
  try {
    if (!navigator.clipboard?.writeText) throw new Error();
    await navigator.clipboard.writeText(text);
  } catch {
    const previous = document.activeElement;
    const field = element('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    (preview.open ? preview : detail.open ? detail : document.body).append(field);
    field.select();
    try {
      if (!document.execCommand('copy')) throw new Error();
    } catch {
      return toast('复制失败，请手动选择内容');
    } finally {
      field.remove();
      previous?.focus({ preventScroll: true });
    }
  }
  toast('已复制');
}

async function getDetail(card) {
  if (!bucketPath.test(card.detailBucket ?? '')) throw new Error();
  const key = meta.buildId + '/' + card.detailBucket;
  if (!detailCache.has(key)) {
    detailCache.set(key, fetchJson(card.detailBucket).catch(error => {
      detailCache.delete(key);
      throw error;
    }));
  }
  const bucket = await detailCache.get(key);
  for (const id of [card.id, ...(card.idAliases ?? [])]) {
    const record = resolveDetailRecord(bucket, id);
    if (record) return record;
  }
  throw new Error();
}

async function copyFromCard(card, mode, trigger) {
  trigger.disabled = true;
  try {
    await copy(formatCopyText(await getDetail(card), mode));
  } catch {
    toast('详情加载失败，请重试');
  } finally {
    trigger.disabled = false;
  }
}

function isSaved(card) {
  const aliases = new Set([card.id, ...(card.idAliases ?? [])]);
  return [...favorites.values()].some(saved =>
    [saved.id, ...(saved.idAliases ?? [])].some(id => aliases.has(id)));
}

function updateFavorite(card, trigger) {
  const wasSaved = isSaved(card);
  const next = toggleFavoriteSnapshot(favorites, card);
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify({ version: 1, items: [...next.values()] }));
  } catch {
    return toast('收藏保存失败，请检查浏览器存储权限');
  }
  favorites = next;
  toast(wasSaved ? '已取消收藏' : '已收藏');
  if (state.view === 'favorites') {
    loadView().then(() => (grid.querySelector('button') ?? byId('heading')).focus({ preventScroll: true }));
  } else {
    trigger.setAttribute('aria-pressed', String(!wasSaved));
    trigger.textContent = wasSaved ? '收藏' : '已收藏';
  }
}

function renderCard(card) {
  const article = element('article', null, 'card');
  const content = element('div', null, 'card-content');
  const badges = element('div', null, 'badges');
  const category = meta.categories.find(item => item.slug === card.category);
  badges.append(element('span', category?.name ?? card.category, 'badge'), badge(card.linkStatus, card.hasLinks));
  for (const platform of card.providers ?? []) {
    badges.append(element('span', platformLabel(platform), 'badge'));
  }
  const heading = element('h2');
  heading.append(button(card.title, trigger => openDetail(card, trigger), 'title-button'));
  const actions = element('div', null, 'actions');
  const save = button(isSaved(card) ? '已收藏' : '收藏', trigger => updateFavorite(card, trigger));
  save.setAttribute('aria-pressed', String(isSaved(card)));
  actions.append(button('复制标题', () => copy(card.title)), button('复制正文', trigger => copyFromCard(card, 'body', trigger)));
  if (card.hasLinks) actions.append(button('复制链接', trigger => copyFromCard(card, 'links', trigger)));
  actions.append(save);
  content.append(badges, heading);
  if (card.summary) content.append(element('p', card.summary, 'summary'));
  content.append(actions);
  article.append(cardCover(card.cover, ''), content);
  return article;
}

function platformLabel(id) {
  return meta.providers.find(item => item.id === id)?.name ?? providerName(id);
}

function externalLink(label, url) {
  const href = safeExternalUrl(url);
  if (!href) return element('span', label);
  const node = element('a', label);
  node.href = href;
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  return node;
}

function showDialog(dialog, trigger) {
  dialogTriggers.set(dialog, trigger);
  dialog.querySelector('.dialog-toast').textContent = '';
  dialog.showModal();
}

function showImage(path, title, trigger) {
  const content = byId('preview-content');
  const img = element('img', null, 'preview-image');
  img.alt = title;
  img.decoding = 'async';
  img.addEventListener('error', () => content.replaceChildren(element('p', '图片加载失败')), { once: true });
  img.src = './' + path;
  content.replaceChildren(img);
  showDialog(preview, trigger);
}

function renderDetail(record) {
  const content = byId('detail-content');
  const actions = element('div', null, 'actions');
  actions.append(button('复制标题', () => copy(formatCopyText(record, 'title'))),
    button('复制正文', () => copy(formatCopyText(record, 'body'))),
    button('复制全部', () => copy(formatCopyText(record, 'all'))));
  content.replaceChildren(actions);
  if (record.flags?.includes('partial')) content.append(element('p', '来源仅保留部分内容'));
  if (record.body) content.append(element('p', record.body, 'detail-body'));
  const images = [...new Set([record.cover, ...(record.gallery ?? [])])].filter(path => coverPath.test(path ?? ''));
  if (images.length) {
    const gallery = element('div', null, 'gallery');
    images.forEach((path, index) => {
      const tile = button(null, trigger => showImage(path, record.title, trigger));
      tile.setAttribute('aria-label', '查看第 ' + (index + 1) + ' 张图片');
      tile.append(cardCover(path, ''));
      gallery.append(tile);
    });
    content.append(gallery);
  }
  if (record.links?.length) {
    content.append(element('h3', '资源链接'));
    const platforms = new Set();
    for (const link of record.links) {
      const row = element('div', null, 'link-row');
      row.append(externalLink(platformLabel(link.provider), link.url), badge(link.status));
      if (safeExternalUrl(link.url)) platforms.add(link.provider);
      if (link.code) row.append(element('span', '提取码 ' + link.code));
      content.append(row);
    }
    const copies = element('div', null, 'actions');
    for (const id of platforms) {
      copies.append(button('复制' + platformLabel(id), () => copy(formatCopyText(record, 'provider:' + id))));
    }
    content.append(copies);
  }
  if (record.sources?.length) {
    content.append(element('h3', '来源'));
    const list = element('ul');
    for (const source of record.sources) {
      const item = element('li');
      item.append(externalLink([source.source, source.forum].filter(Boolean).join(' · '), source.sourceUrl));
      list.append(item);
    }
    content.append(list);
  }
}

async function openDetail(card, trigger) {
  const token = ++detailRequest;
  byId('detail-title').textContent = card.title;
  byId('detail-content').replaceChildren(element('p', '正在加载详情…'));
  if (!detail.open) showDialog(detail, trigger);
  try {
    const record = await getDetail(card);
    if (token === detailRequest && detail.open) renderDetail(record);
  } catch {
    if (token === detailRequest && detail.open) {
      byId('detail-content').replaceChildren(element('p', '详情加载失败'),
        button('重试', () => openDetail(card, trigger)));
    }
  }
}

for (const dialog of [detail, preview]) {
  const live = element('div', null, 'dialog-toast');
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  dialog.append(live);
  dialog.addEventListener('close', () => {
    if (dialog === detail) detailRequest++;
    const trigger = dialogTriggers.get(dialog);
    (trigger?.isConnected ? trigger : byId('heading')).focus({ preventScroll: true });
  });
}

async function loadSearch(categories, signal) {
  const paths = categories.flatMap(category => Array.from({ length: category.searchParts }, (_, index) =>
    'data/search/' + category.slug + '/part-' + String(index + 1).padStart(2, '0') + '.json'));
  const chunks = new Array(paths.length);
  let next = 0;
  let completed = 0;
  async function worker() {
    while (!signal.aborted && next < paths.length) {
      const index = next++;
      const path = paths[index];
      if (!searchCache.has(path)) {
        const data = await fetchJson(path, signal);
        signal.throwIfAborted();
        searchCache.set(path, data.items);
      }
      chunks[index] = searchCache.get(path);
      completed++;
      result.textContent = '正在加载搜索索引 ' + completed + ' / ' + paths.length;
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, paths.length) }, worker));
  signal.throwIfAborted();
  return chunks.flat();
}

function renderPagination(page, totalPages) {
  pagination.replaceChildren();
  pagination.hidden = totalPages <= 1;
  more.hidden = page >= totalPages;
  more.disabled = false;
  const go = number => navigate({ page: number }, true);
  const previous = button('上一页', () => go(page - 1));
  previous.disabled = page <= 1;
  pagination.append(previous);
  const pages = [...new Set([1, page - 1, page, page + 1, totalPages])]
    .filter(number => number >= 1 && number <= totalPages).sort((a, b) => a - b);
  for (const [index, number] of pages.entries()) {
    if (index && number - pages[index - 1] > 1) pagination.append(element('span', '…'));
    const control = button(String(number), () => go(number));
    control.setAttribute('aria-label', '第 ' + number + ' 页');
    if (number === page) control.setAttribute('aria-current', 'page');
    pagination.append(control);
  }
  const next = button('下一页', () => go(page + 1));
  next.disabled = page >= totalPages;
  pagination.append(next);
}

function syncControls() {
  if (!composing && !inputTimer && query.value !== state.q) query.value = state.q;
  for (const id of filters) byId(id).value = state[id];
  for (const link of document.querySelectorAll('#navigation a')) {
    if (link.dataset.view === state.view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  byId('heading').textContent = state.view === 'favorites' ? '我的收藏' :
    meta.categories.find(item => item.slug === state.category)?.name ?? '全部资源';
}

async function loadView({ append = false, moveFocus = false } = {}) {
  if (!meta) return;
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const { signal } = controller;
  const scope = meta.categories.find(item => item.slug === state.category);
  if (state.category !== 'all' && !scope) state = { ...state, category: 'all' };
  syncControls();
  const view = state;
  const pageSize = meta.pageSize || 36;
  const requestedPage = append ? lastPage + 1 : view.page;
  grid.setAttribute('aria-busy', 'true');
  retry.hidden = true;
  if (!append) {
    grid.replaceChildren();
    pagination.hidden = true;
    more.hidden = true;
  }
  more.disabled = true;
  result.textContent = '正在加载资源…';
  try {
    let items, total, totalPages, page;
    const advanced = view.q || view.provider !== 'all' || view.status !== 'all' || view.sort !== 'default';
    if (view.view === 'favorites' || advanced) {
      const pool = view.view === 'favorites' ? [...favorites.values()] :
        await loadSearch(scope ? [scope] : meta.categories, signal);
      const matchingState = !scope && view.view === 'catalog' && view.sort === 'default' ? { ...view, sort: 'newest' } : view;
      const matches = filterAndSortItems(pool, matchingState);
      total = matches.length;
      totalPages = Math.ceil(total / pageSize);
      page = Math.min(requestedPage, totalPages || 1);
      items = matches.slice((page - 1) * pageSize, page * pageSize);
    } else {
      total = scope?.count ?? meta.total;
      totalPages = scope?.catalogPages ?? meta.allCatalogPages;
      page = Math.min(requestedPage, totalPages || 1);
      items = totalPages ? (await fetchJson('data/catalog/' + view.category + '/page-' +
        String(page).padStart(4, '0') + '.json', signal)).items : [];
    }
    signal.throwIfAborted();
    if (!append && page !== state.page) {
      state = { ...state, page };
      history.replaceState(null, '', buildHashRoute(state));
    }
    const firstNewIndex = grid.children.length;
    grid.append(...items.map(renderCard));
    lastPage = page;
    result.textContent = total ? '共 ' + total.toLocaleString('zh-CN') + ' 项 · 已显示 ' + grid.children.length + ' 项' :
      view.view === 'favorites' && !favorites.size ? '还没有收藏。可在资源卡片上点击「收藏」。' : '没有符合条件的资源';
    renderPagination(page, totalPages);
    if (append) grid.children[firstNewIndex]?.querySelector('button')?.focus();
    if (moveFocus) byId('heading').focus();
  } catch {
    if (!signal.aborted) {
      controller.abort();
      result.textContent = '资源加载失败，请重试';
      retry.hidden = false;
      retry.onclick = () => loadView({ append, moveFocus });
    }
  } finally {
    if (request === controller) grid.setAttribute('aria-busy', 'false');
  }
}

function navigate(changes, moveFocus = false) {
  clearTimeout(inputTimer);
  inputTimer = null;
  state = { ...state, ...changes };
  const hash = buildHashRoute(state);
  if (location.hash !== hash) history.pushState(null, '', hash);
  void loadView({ moveFocus });
}

function scheduleSearch() {
  clearTimeout(inputTimer);
  request?.abort();
  inputTimer = setTimeout(() => navigate({ q: query.value.trim(), page: 1 }), 260);
}

query.addEventListener('compositionstart', () => {
  composing = true;
  clearTimeout(inputTimer);
  inputTimer = null;
});
query.addEventListener('compositionend', () => {
  composing = false;
  scheduleSearch();
});
query.addEventListener('input', event => {
  if (!composing && !event.isComposing) scheduleSearch();
});
byId('filters').addEventListener('submit', event => {
  event.preventDefault();
  if (!composing) navigate({ q: query.value.trim(), page: 1 });
});
for (const id of filters) byId(id).addEventListener('change', () =>
  navigate({ [id]: byId(id).value, q: composing ? state.q : query.value.trim(), page: 1 }));
more.addEventListener('click', () => loadView({ append: true }));
window.addEventListener('hashchange', () => {
  clearTimeout(inputTimer);
  inputTimer = null;
  state = parseHashRoute(location.hash);
  void loadView();
});
window.addEventListener('storage', event => {
  if (event.key === FAVORITES_KEY || event.key === null) {
    favorites = normalizeFavorites(event.newValue);
    void loadView();
  }
});

async function start() {
  retry.hidden = true;
  try {
    meta = await fetchJson('data/meta.json');
    byId('category').append(...meta.categories.map(category => {
      const option = element('option', category.name);
      option.value = category.slug;
      return option;
    }));
    await loadView();
  } catch {
    result.textContent = '资源清单加载失败，请重试';
    grid.setAttribute('aria-busy', 'false');
    retry.hidden = false;
    retry.onclick = start;
  }
}
void start();
