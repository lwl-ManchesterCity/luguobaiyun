import { api, friendlyError } from './api.js';
import { config } from './config.js';
import { createMapAdapter } from './map/adapter.js';
import { resolveTarget, distanceMeters, nearestPlace, LANDMARK_SNAP_METERS } from './geo.js';
import { wgs84ToGcj02 } from './datum.js';
import { latestByAnchor } from './feed-preview.js';
import { reencodeImage, blobToBase64 } from './image-pipeline.js';

const $ = id => document.getElementById(id);
let map = createMapAdapter();
const state = {
  anchors: [],
  feed: [],
  picking: false,
  pendingPick: null,
  sheetTarget: null,
  imageBlob: null,
  openAnchorId: null,
  adminToken: sessionStorage.getItem('luguo-admin') ?? null,
  submitting: false,
  stubAnchorIds: new Set(),
  coordPick: null,
  coordPicks: new Map(),
  landmarks: [],
  lastFocus: null,
};

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 3200);
}

function timeAgo(iso) {
  const diff = Date.now() - Date.parse(iso);
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return new Date(iso).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
}

const anchorById = id => state.anchors.find(a => a.id === id);

async function refreshAnchors() {
  const list = await api.anchors();
  state.anchors = state.stubAnchorIds.size
    ? list.map(a => (state.stubAnchorIds.has(a.id) ? { ...a, coordNote: '示意坐标' } : a))
    : list;
  map.setAnchors(state.anchors);
}

// 本地夹具的示意坐标清单只存在于 dev 服务器；生产无此端点，静默跳过。
async function loadStubAnchorIds() {
  if (!['127.0.0.1', 'localhost'].includes(location.hostname)) return;
  try {
    const response = await fetch('/__dev/coords');
    if (!response.ok) return;
    const data = await response.json();
    state.stubAnchorIds = new Set(data.stubAnchorIds ?? []);
  } catch { /* 非 dev 服务器 */ }
}

// 景点吸附用的官方/沿途点位（WGS → GCJ，与锚点同一坐标系）。
async function loadLandmarks() {
  try {
    const response = await fetch('/data/landmarks.json');
    if (!response.ok) return;
    const data = await response.json();
    state.landmarks = (data.landmarks ?? []).map(item => {
      const gcj = wgs84ToGcj02(item.lng, item.lat);
      return { name: item.name, lng: gcj.lng, lat: gcj.lat };
    });
  } catch { /* 景点清单缺失时只允许点已有景点标签 */ }
}

async function refreshFeed() {
  state.feed = await api.latest(30);
  map.setPreviews(latestByAnchor(state.feed));
  const list = $('feed-list');
  list.innerHTML = '';
  $('feed-empty').hidden = state.feed.length > 0;
  for (const card of state.feed) {
    const item = document.createElement('li');
    item.className = 'feed-item';
    const where = document.createElement('p');
    where.className = 'where';
    where.textContent = anchorById(card.anchorId)?.name ?? '山里的某个角落';
    const snippet = document.createElement('p');
    snippet.className = 'snippet';
    snippet.textContent = card.text ?? '📷 一张图';
    const when = document.createElement('p');
    when.className = 'when';
    when.textContent = timeAgo(card.createdAt);
    item.append(where, snippet, when);
    if (card.imageUrl) {
      const img = document.createElement('img');
      img.src = card.imageUrl;
      img.alt = '';
      img.loading = 'lazy';
      item.appendChild(img);
    }
    item.addEventListener('click', () => {
      setFeedOpen(false);
      map.focusAnchor(card.anchorId);
      openThread(card.anchorId);
    });
    list.appendChild(item);
  }
}

function cardElement(card) {
  const el = document.createElement('article');
  el.className = 'card' + (card.kind === 'text' ? ' text-only' : '');
  if (card.imageUrl) {
    const img = document.createElement('img');
    img.src = card.imageUrl;
    img.alt = '山友留下的图';
    img.loading = 'lazy';
    el.appendChild(img);
  }
  if (card.text) {
    const text = document.createElement('p');
    text.className = 'card-text';
    text.textContent = card.text;
    el.appendChild(text);
  }
  const meta = document.createElement('div');
  meta.className = 'card-meta';
  const when = document.createElement('span');
  when.textContent = timeAgo(card.createdAt);
  meta.appendChild(when);
  if (card.isSample) {
    const badge = document.createElement('span');
    badge.className = 'chip chip-sample';
    badge.textContent = '示例';
    meta.appendChild(badge);
  }
  if (state.adminToken) {
    const del = document.createElement('button');
    del.className = 'btn admin-delete';
    del.type = 'button';
    del.textContent = '删除';
    del.addEventListener('click', async () => {
      if (!confirm('删除这条卡？')) return;
      try {
        await api.adminDelete(card.id, state.adminToken);
        toast('已删除');
        await Promise.all([refreshAnchors(), refreshFeed()]);
        if (state.openAnchorId) openThread(state.openAnchorId);
      } catch (error) { handleAdminError(error.code); }
    });
    meta.appendChild(del);
  }
  el.appendChild(meta);
  return el;
}

async function openThread(anchorId) {
  const anchor = anchorById(anchorId);
  if (!anchor) { toast('这个地点不在了'); return; }
  state.openAnchorId = anchorId;
  state.lastFocus = document.activeElement;
  $('thread-title').textContent = anchor.name;
  $('thread-meta').textContent = `${anchor.kind === 'free' ? '自由钉' : '命名景点'} · ${anchor.cardCount} 条记忆${anchor.coordNote ? ` · ${anchor.coordNote}` : ''}`;
  const list = $('thread-list');
  list.innerHTML = '';
  $('thread-empty').hidden = true;
  $('thread-drawer').hidden = false;
  $('drawer-backdrop').hidden = false;
  $('thread-close').focus();
  try {
    const cards = await api.cardsByAnchor(anchorId);
    $('thread-empty').hidden = cards.length > 0;
    for (const card of cards) list.appendChild(cardElement(card));
  } catch (error) {
    toast(friendlyError(error.code));
  }
}

function closeThread() {
  state.openAnchorId = null;
  $('thread-drawer').hidden = true;
  $('drawer-backdrop').hidden = true;
  const back = state.lastFocus;
  state.lastFocus = null;
  if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
}

function openAdminPanel() {
  renderPoiPickList();
  $('admin-panel').hidden = false;
  $('admin-backdrop').hidden = false;
}

function closeAdminPanel() {
  $('admin-panel').hidden = true;
  $('admin-backdrop').hidden = true;
}

function renderPoiPickList() {
  const pending = state.anchors.filter(a => a.kind === 'poi' && state.stubAnchorIds.has(a.id));
  const list = $('poi-pick-list');
  list.innerHTML = '';
  $('poi-pick-empty').hidden = pending.length > 0;
  for (const anchor of pending) {
    const item = document.createElement('li');
    item.className = 'poi-pick-item';
    const info = document.createElement('div');
    const name = document.createElement('p');
    name.className = 'poi-pick-name';
    name.textContent = anchor.name;
    const note = document.createElement('p');
    note.className = 'muted small';
    const picked = state.coordPicks.get(anchor.id);
    note.textContent = picked
      ? `已点选：${picked.lng.toFixed(6)}, ${picked.lat.toFixed(6)}`
      : '示意坐标，待补真实坐标';
    info.append(name, note);
    const actions = document.createElement('div');
    actions.className = 'poi-pick-actions';
    const pickBtn = document.createElement('button');
    pickBtn.className = 'btn btn-ghost btn-small';
    pickBtn.type = 'button';
    pickBtn.textContent = '去点选';
    pickBtn.addEventListener('click', () => {
      closeAdminPanel();
      state.coordPick = anchor.id;
      startPick();
    });
    const saveBtn = document.createElement('button');
    saveBtn.className = 'btn btn-accent btn-small';
    saveBtn.type = 'button';
    saveBtn.textContent = '保存';
    saveBtn.disabled = !picked;
    saveBtn.addEventListener('click', () => saveCoordPick(anchor.id));
    actions.append(pickBtn, saveBtn);
    item.append(info, actions);
    list.appendChild(item);
  }
}

async function saveCoordPick(anchorId) {
  const picked = state.coordPicks.get(anchorId);
  if (!picked || !state.adminToken) return;
  try {
    const result = await api.adminPoiCoordinate(anchorId, picked.lng, picked.lat, state.adminToken);
    state.coordPicks.delete(anchorId);
    toast(`已补写：${anchorById(anchorId)?.name ?? anchorId}（${result.lng.toFixed(6)}, ${result.lat.toFixed(6)}）`);
    await loadStubAnchorIds();
    await refreshAnchors();
    renderPoiPickList();
  } catch (error) {
    handleAdminError(error.code);
  }
}

function startPick() {
  closeThread();
  state.picking = true;
  map.setPicking(true);
  $('pick-hint').hidden = false;
}

function stopPick() {
  state.picking = false;
  map.setPicking(false);
  $('pick-hint').hidden = true;
}

function showConfirm(pick) {
  let target = resolveTarget({ lng: pick.lng, lat: pick.lat, zoom: map.getZoom(), anchors: state.anchors });
  if (target.type === 'out_of_bounds') { toast('只能在白云山范围内落钉'); return; }
  // 已有自由钉：直接开它的线程，不再让人起新名字。
  if (target.type === 'free_nearby') { openThread(target.anchorId); return; }
  // 空白处不再新建「新自由钉」：吸附到最近景点，吸附不到就请用户点景点名。
  if (target.type === 'free_new') {
    const near = nearestPlace(state.landmarks, pick.lng, pick.lat, LANDMARK_SNAP_METERS);
    if (!near) {
      toast('这里不是已收录的景点，请点地图上的景点名');
      startPick();
      return;
    }
    target = { type: 'landmark', name: near.name, lng: near.lng, lat: near.lat, distance: near.distance };
  }
  const lng = target.type === 'landmark' ? target.lng : pick.lng;
  const lat = target.type === 'landmark' ? target.lat : pick.lat;
  state.pendingPick = { lng, lat, zoom: map.getZoom(), target };
  $('confirm-target').textContent = target.type === 'poi'
    ? `${anchorById(target.anchorId)?.name ?? '景点'}（景点）`
    : `${target.name}（景点）`;
  $('confirm-coords').textContent = `${lng.toFixed(5)}, ${lat.toFixed(5)} · 缩放 ${Math.round(map.getZoom())}`;
  $('confirm-modal').hidden = false;
}

function confirmTarget() {
  const { lng, lat, zoom, target } = state.pendingPick;
  if (target.type === 'poi') return { anchorId: target.anchorId, label: anchorById(target.anchorId)?.name };
  if (target.type === 'landmark') return { lng, lat, zoom, name: target.name, label: target.name };
  return null;
}

function openSheet(target) {
  state.sheetTarget = target;
  state.imageBlob = null;
  $('card-text').value = '';
  $('text-count').textContent = '0';
  $('card-image').value = '';
  $('image-preview').hidden = true;
  $('sheet-error').hidden = true;
  $('sheet-target').textContent = `发布到：${target.label ?? '所选位置'}`;
  $('sheet-submit').disabled = true;
  $('publish-sheet').hidden = false;
  $('sheet-backdrop').hidden = false;
  $('card-text').focus();
}

function closeSheet() {
  $('publish-sheet').hidden = true;
  $('sheet-backdrop').hidden = true;
  state.sheetTarget = null;
}

function updateSubmitState() {
  $('sheet-submit').disabled = state.submitting || (!$('card-text').value.trim() && !state.imageBlob);
}

async function submitCard() {
  if (state.submitting || !state.sheetTarget) return;
  state.submitting = true;
  updateSubmitState();
  $('sheet-error').hidden = true;
  try {
    const payload = { ...state.sheetTarget };
    delete payload.label;
    const text = $('card-text').value.trim();
    if (text) payload.text = text;
    if (state.imageBlob) payload.image = { data: await blobToBase64(state.imageBlob) };
    const result = await api.publish(payload);
    closeSheet();
    stopPick();
    await Promise.all([refreshAnchors(), refreshFeed()]);
    toast('留言已发布');
    map.focusAnchor(result.anchor.id);
    openThread(result.anchor.id);
  } catch (error) {
    $('sheet-error').textContent = friendlyError(error.code);
    $('sheet-error').hidden = false;
  } finally {
    state.submitting = false;
    updateSubmitState();
  }
}

const MAP_ERROR_TEXT = {
  amap_key_required: '底图未配置 Key',
  map_style_failed: '底图样式加载失败',
  map_load_timeout: '底图加载超时（检查网络或系统代理）',
  map_load_failed: '底图加载失败（检查网络或系统代理）',
  tile_load_failed: '底图瓦片加载失败',
  map_render_timeout: '底图渲染超时（检查网络或系统代理）',
};

function showMapError(code) {
  $('map-error-text').textContent = MAP_ERROR_TEXT[code] ?? '底图加载失败';
  $('map-error').hidden = false;
}

// 重试期间保持遮罩（否则地图区会先白屏 15 秒才报错）
function showMapLoading() {
  $('map-error-text').textContent = '正在重新加载底图…';
  $('map-error').hidden = false;
}

async function boot() {
  if (['127.0.0.1', 'localhost'].includes(location.hostname)) $('local-chip').hidden = false;
  if (new URLSearchParams(location.search).get('admin') === '1') {
    document.body.classList.add('is-admin');
    $('admin-btn').hidden = false;
    if (state.adminToken) $('admin-btn').textContent = '管理中';
    syncAdmin();
  }
  try {
    await loadStubAnchorIds();
    await Promise.all([loadLandmarks(), map.init($('map-container'))]);
  } catch (error) {
    showMapError(error?.message);
    return;
  }
  $('map-error').hidden = true;
  map.onError(code => showMapError(code));
  map.onPick(pick => {
    if (!state.picking) return;
    const coordAnchorId = state.coordPick;
    stopPick();
    state.coordPick = null;
    if (coordAnchorId) {
      state.coordPicks.set(coordAnchorId, { lng: pick.lng, lat: pick.lat });
      openAdminPanel();
    } else {
      showConfirm(pick);
    }
  });
  map.onAnchorClick(id => { if (!state.picking) openThread(id); });
  // 点沿途景点/底图地名：同名景点直接开线程；没有线程的地点直接进「写留言」，
  // 名字就是景点名，不再弹「新自由钉 / 起个名字」那一步。
  map.onPlace?.(({ name, lng, lat }) => {
    if (state.picking) return;
    const anchor = state.anchors.find(a => a.name === name && distanceMeters(lng, lat, a.lng, a.lat) < 600);
    if (anchor) {
      // 官方景点：已有内容就开线程；还没有就直奔发布面板，发帖挂在景点点位上（不再新建自由钉）。
      if (anchor.cardCount > 0) openThread(anchor.id);
      else openSheet({ anchorId: anchor.id, label: anchor.name });
      return;
    }
    openSheet({ lng, lat, zoom: map.getZoom(), name, label: name });
  });
  try {
    await Promise.all([refreshAnchors(), refreshFeed()]);
  } catch (error) {
    toast(friendlyError(error.code));
  }
}

function dropAdmin() {
  state.adminToken = null;
  sessionStorage.removeItem('luguo-admin');
  $('admin-btn').textContent = '管理';
}

function handleAdminError(code) {
  if (code === 'forbidden' || code === 'service_not_configured') dropAdmin();
  toast(friendlyError(code));
}

async function enterAdmin() {
  const token = prompt('管理口令（Sites Secret ADMIN_TOKEN）');
  if (!token) return;
  try {
    await api.adminCheck(token);
  } catch (error) {
    dropAdmin();
    toast(friendlyError(error.code));
    return;
  }
  state.adminToken = token;
  sessionStorage.setItem('luguo-admin', token);
  $('admin-btn').textContent = '管理中';
  toast('管理模式已开启');
  if (state.openAnchorId) openThread(state.openAnchorId);
  openAdminPanel();
}

async function resetAll() {
  if (!confirm('一键重置？将清除游客卡与临时地点，保留景点与示例种子。')) return;
  try {
    const result = await api.adminReset(state.adminToken);
    toast(`已重置：${result.deletedCards} 条卡、${result.deletedFreeAnchors} 个自由钉`);
    closeThread();
    await Promise.all([refreshAnchors(), refreshFeed()]);
  } catch (error) {
    handleAdminError(error.code);
  }
}

async function syncAdmin() {
  if (!state.adminToken) return;
  try { await api.adminCheck(state.adminToken); }
  catch { dropAdmin(); }
}

$('pick-cancel').addEventListener('click', () => { state.coordPick = null; stopPick(); });
$('zoom-in').addEventListener('click', () => map.zoomBy(1));
$('zoom-out').addEventListener('click', () => map.zoomBy(-1));
$('zoom-fit').addEventListener('click', () => map.fitBounds());
$('birdseye').addEventListener('click', () => {
  const button = $('birdseye');
  const on = button.getAttribute('aria-pressed') !== 'true';
  map.setBirdseye?.(on);
  button.setAttribute('aria-pressed', String(on));
});
$('map-retry').addEventListener('click', async () => {
  showMapLoading();
  map.destroy?.();
  map = createMapAdapter();
  $('birdseye').setAttribute('aria-pressed', 'false');
  await boot();
});
$('thread-close').addEventListener('click', closeThread);
$('drawer-backdrop').addEventListener('click', closeThread);
$('thread-publish').addEventListener('click', () => {
  const anchor = anchorById(state.openAnchorId);
  if (!anchor) return;
  closeThread();
  openSheet({ anchorId: anchor.id, label: anchor.name });
});
$('confirm-cancel').addEventListener('click', () => { $('confirm-modal').hidden = true; });
$('confirm-ok').addEventListener('click', () => {
  const target = confirmTarget();
  if (!target) return;
  $('confirm-modal').hidden = true;
  openSheet(target);
});
$('sheet-close').addEventListener('click', closeSheet);
$('sheet-backdrop').addEventListener('click', closeSheet);
$('card-text').addEventListener('input', () => {
  $('text-count').textContent = String([...$('card-text').value].length);
  updateSubmitState();
});
$('card-image').addEventListener('change', async () => {
  const file = $('card-image').files?.[0];
  if (!file) return;
  $('sheet-error').hidden = true;
  try {
    state.imageBlob = await reencodeImage(file);
    $('image-preview-img').src = URL.createObjectURL(state.imageBlob);
    $('image-preview').hidden = false;
  } catch (error) {
    state.imageBlob = null;
    $('card-image').value = '';
    $('sheet-error').textContent = friendlyError(error.code);
    $('sheet-error').hidden = false;
  }
  updateSubmitState();
});
$('image-remove').addEventListener('click', () => {
  state.imageBlob = null;
  $('card-image').value = '';
  $('image-preview').hidden = true;
  updateSubmitState();
});
$('sheet-submit').addEventListener('click', submitCard);
const feedDesktop = window.matchMedia('(min-width: 1280px)');
// 窄屏的「最新留言」是抽屉，会盖住顶栏；被盖住的按钮要移出 Tab 顺序，
// 否则会出现「看不见却能被聚焦/回车触发」的隐藏按钮。
function syncFeedInert() {
  const open = $('feed-panel').classList.contains('open') && !feedDesktop.matches;
  const topbar = document.querySelector('.topbar');
  const controls = document.querySelector('.map-controls');
  if (topbar) topbar.inert = open;
  if (controls) controls.inert = open;
}
function setFeedOpen(open, { refresh = true } = {}) {
  $('feed-panel').classList.toggle('open', open);
  $('feed-toggle').setAttribute('aria-expanded', String(open));
  // 面板开着时不需要再显示「最新留言」入口；关掉后它要能重新打开面板。
  $('feed-toggle').hidden = open;
  syncFeedInert();
  if (open && refresh) refreshFeed().catch(() => {});
}
$('feed-toggle').addEventListener('click', () => setFeedOpen(true));
$('feed-close').addEventListener('click', () => setFeedOpen(false));
feedDesktop.addEventListener('change', () => {
  if (feedDesktop.matches && !$('feed-panel').classList.contains('open')) setFeedOpen(true, { refresh: false });
  syncFeedInert();
});
// 桌面默认显示留言列；手机默认收起，点「最新留言」再打开。
setFeedOpen(feedDesktop.matches, { refresh: false });
$('admin-btn').addEventListener('click', () => {
  if (!state.adminToken) enterAdmin();
  else if ($('admin-panel').hidden) openAdminPanel();
  else closeAdminPanel();
});
$('admin-close').addEventListener('click', closeAdminPanel);
$('admin-backdrop').addEventListener('click', closeAdminPanel);
$('admin-reset').addEventListener('click', resetAll);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (!$('confirm-modal').hidden) $('confirm-modal').hidden = true;
  else if (!$('publish-sheet').hidden) closeSheet();
  else if (!$('admin-panel').hidden) closeAdminPanel();
  else if (!$('thread-drawer').hidden) closeThread();
  else if (state.picking) { state.coordPick = null; stopPick(); }
});

if (['127.0.0.1', 'localhost'].includes(location.hostname)) window.__pickTest = startPick;
boot();