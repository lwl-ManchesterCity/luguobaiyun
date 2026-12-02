import { BAIYUN_BOUNDS, clampZoom } from '../geo.js';
import { HIT_RADIUS_PX, labelPriority, planLabels, resolvePointer } from './hit-test.js';

const W = 1000, H = 750;
const worldX = lng => (lng - BAIYUN_BOUNDS.minLng) / (BAIYUN_BOUNDS.maxLng - BAIYUN_BOUNDS.minLng) * W;
const worldY = lat => (BAIYUN_BOUNDS.maxLat - lat) / (BAIYUN_BOUNDS.maxLat - BAIYUN_BOUNDS.minLat) * H;

const SCENERY = `
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#101c16"/><stop offset="1" stop-color="#0d1411"/>
  </linearGradient>
</defs>
<rect x="-400" y="-400" width="1800" height="1550" fill="url(#sky)"/>
<path d="M -100 620 L 120 380 L 260 520 L 420 260 L 560 470 L 700 330 L 860 540 L 1100 420 L 1100 900 L -100 900 Z" fill="#16241d"/>
<path d="M -100 700 L 180 500 L 340 640 L 520 420 L 680 600 L 840 480 L 1100 660 L 1100 900 L -100 900 Z" fill="#1b2c23"/>
<path d="M 60 750 Q 240 600 400 660 T 720 620 T 1000 700" fill="none" stroke="#2a3a31" stroke-width="26" stroke-linecap="round"/>
<path d="M 120 720 Q 300 560 470 600 T 800 520" fill="none" stroke="#e8963c" stroke-width="3" stroke-dasharray="10 8" opacity="0.65"/>
<path d="M 470 600 Q 520 480 560 430" fill="none" stroke="#e8963c" stroke-width="3" stroke-dasharray="10 8" opacity="0.65"/>
<ellipse cx="255" cy="330" rx="70" ry="34" fill="#1d3a3f" stroke="#2a4a50" stroke-width="2"/>
<g fill="#24382c">
  <circle cx="150" cy="560" r="14"/><circle cx="205" cy="585" r="11"/><circle cx="620" cy="540" r="15"/>
  <circle cx="675" cy="565" r="10"/><circle cx="820" cy="600" r="13"/><circle cx="420" cy="640" r="12"/>
</g>`;

export function heatTier(cardCount) {
  if (cardCount >= 4) return 'heat-2';
  if (cardCount >= 1) return 'heat-1';
  return 'heat-0';
}

export function createStubMap() {
  let container, svg, scene, layer, resizeObserver;
  let center = { lng: (BAIYUN_BOUNDS.minLng + BAIYUN_BOUNDS.maxLng) / 2, lat: (BAIYUN_BOUNDS.minLat + BAIYUN_BOUNDS.maxLat) / 2 };
  let zoom = 13;
  let anchors = [];
  const markerEls = new Map();
  let pickCb = null, anchorCb = null;
  let drag = null;
  let labelsDirty = true;

  const size = () => ({ w: container.clientWidth, h: container.clientHeight });
  const scales = () => {
    const { w, h } = size();
    const z = 2 ** (zoom - 13);
    return { sx: w / W * z, sy: h / H * z, z };
  };
  const toScreen = (lng, lat) => {
    const { w, h } = size();
    const { sx, sy } = scales();
    return { x: w / 2 + (worldX(lng) - worldX(center.lng)) * sx, y: h / 2 + (worldY(lat) - worldY(center.lat)) * sy };
  };
  const toLngLat = (x, y) => {
    const { w, h } = size();
    const { sx, sy } = scales();
    const wx = worldX(center.lng) + (x - w / 2) / sx;
    const wy = worldY(center.lat) + (y - h / 2) / sy;
    return {
      lng: BAIYUN_BOUNDS.minLng + wx / W * (BAIYUN_BOUNDS.maxLng - BAIYUN_BOUNDS.minLng),
      lat: BAIYUN_BOUNDS.maxLat - wy / H * (BAIYUN_BOUNDS.maxLat - BAIYUN_BOUNDS.minLat),
    };
  };

  function render() {
    const { w, h } = size();
    const { sx, sy } = scales();
    const tx = w / 2 - worldX(center.lng) * sx;
    const ty = h / 2 - worldY(center.lat) * sy;
    scene.setAttribute('transform', `translate(${tx} ${ty}) scale(${sx} ${sy})`);
    positionAll();
    if (labelsDirty) { labelsDirty = false; layoutLabels(); }
  }

  function positionAll() {
    for (const anchor of anchors) {
      const el = markerEls.get(anchor.id);
      if (!el) continue;
      const { x, y } = toScreen(anchor.lng, anchor.lat);
      place(el, x, y);
    }
  }

  // 视口外的锚点直接隐藏（不钳到边缘制造假位置）；贴边的内缩，避免标签被裁掉。
  // clamp 只影响屏幕落位，不参与吸附/落点计算。
  function place(el, x, y) {
    const { w, h } = size();
    const bw = el._box?.w ?? 0;
    const bh = el._box?.h ?? 0;
    const half = el._box?.half ?? 0;
    const off = x < -bw / 2 || x > w + bw / 2 || y - half < -bh || y - half > h + bh;
    el.style.visibility = off ? 'hidden' : '';
    el.dataset.offscreen = off ? '1' : '';
    if (off) return;
    const px = Math.min(Math.max(x, bw / 2 + 6), Math.max(bw / 2 + 6, w - bw / 2 - 6));
    const py = Math.min(Math.max(y, half + 6), Math.max(half + 6, h - bh + half - 6));
    el.style.left = px + 'px';
    el.style.top = py + 'px';
  }

  const measure = el => {
    el._box = { w: el.offsetWidth, h: el.offsetHeight, half: (el.querySelector('.dot')?.offsetHeight ?? 0) / 2 };
  };

  // 屏幕圆心表：命中判定只认圆心，不认 DOM 层级（低缩放邻钉热区重叠时按最近圆心取，D9）。
  // 标签矩形一并带上：点标签文字也算点这个钉（标签已让开别人的圆点热区，不会撞车）。
  function dotCenters() {
    const list = [];
    for (const anchor of anchors) {
      const el = markerEls.get(anchor.id);
      if (!el || el.dataset.offscreen) continue;
      const box = el.querySelector('.dot')?.getBoundingClientRect();
      if (!box) continue;
      const label = el.querySelector('.label');
      const rect = label && getComputedStyle(label).display !== 'none' ? label.getBoundingClientRect() : null;
      list.push({
        id: anchor.id,
        kind: anchor.kind,
        x: box.left + box.width / 2,
        y: box.top + box.height / 2,
        label: rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null,
      });
    }
    return list;
  }

  // 标签贪心避让：按「卡数多优先、POI 优先于自由钉」顺序占位；
  // 与已放标签或「别的圆点热区」冲突时只隐藏标签，圆点始终保留。
  function layoutLabels() {
    const items = [];
    for (const anchor of anchors) {
      const el = markerEls.get(anchor.id);
      if (!el) continue;
      const label = el.querySelector('.label');
      if (label) label.classList.remove('is-hidden');
      measure(el);
      items.push({ anchor, el, label });
    }
    items.sort((a, b) => labelPriority(a.anchor, b.anchor));
    const centering = new Map(dotCenters().map(c => [c.id, c]));
    const entries = [];
    for (const { anchor, el, label } of items) {
      if (!label || el.dataset.offscreen) continue;
      const dot = centering.get(anchor.id);
      const rect = label.getBoundingClientRect();
      if (!dot || !rect.width) continue;
      entries.push({ id: anchor.id, label: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }, dot });
    }
    for (const id of planLabels(entries)) {
      const el = markerEls.get(id);
      el.querySelector('.label')?.classList.add('is-hidden');
      measure(el);
    }
    positionAll();
  }

  function buildMarker(anchor) {
    const el = document.createElement('div');
    el.className = `marker ${anchor.kind === 'free' ? 'free' : 'poi'} ${heatTier(anchor.cardCount)}`;
    el.dataset.anchorId = anchor.id;
    el.title = anchor.name;
    const labelText = anchor.coordNote ? `${anchor.name} · ${anchor.coordNote}` : anchor.name;
    const glow = document.createElement('span');
    glow.className = 'glow';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.appendChild(glow);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = labelText;
    el.append(dot, label);
    // 点击统一由 pointerup 的最近圆心命中测试分发：容器 setPointerCapture 会把 click 重定向到容器，
    // 挂在本元素上的 click 在真实浏览器里不会触发（P2-D2 实测发现）。
    return el;
  }

  const adapter = {
    async init(el) {
      container = el;
      container.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><g class="scene">${SCENERY}</g></svg>`;
      svg = container.querySelector('svg');
      svg.setAttribute('viewBox', `0 0 ${container.clientWidth || W} ${container.clientHeight || H}`);
      scene = svg.querySelector('.scene');
      layer = document.createElement('div');
      layer.className = 'marker-layer';
      container.appendChild(layer);

      container.addEventListener('pointerdown', event => {
        drag = { x: event.clientX, y: event.clientY, moved: 0 };
        container.setPointerCapture(event.pointerId);
      });
      container.addEventListener('pointermove', event => {
        if (!drag) return;
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        drag.moved += Math.abs(dx) + Math.abs(dy);
        drag.x = event.clientX; drag.y = event.clientY;
        if (drag.moved > 6) {
          const { sx, sy } = scales();
          center.lng -= dx / sx / W * (BAIYUN_BOUNDS.maxLng - BAIYUN_BOUNDS.minLng);
          center.lat += dy / sy / H * (BAIYUN_BOUNDS.maxLat - BAIYUN_BOUNDS.minLat);
          render();
        }
      });
      container.addEventListener('pointerup', event => {
        const wasClick = drag && drag.moved <= 6;
        drag = null;
        if (!wasClick) return;
        const rect = container.getBoundingClientRect();
        const action = resolvePointer({
          candidates: dotCenters(),
          point: { x: event.clientX, y: event.clientY },
          radius: HIT_RADIUS_PX,
          picking: container.classList.contains('picking'),
        });
        if (action.type === 'anchor') { anchorCb?.(action.anchorId); return; }
        pickCb?.(toLngLat(event.clientX - rect.left, event.clientY - rect.top));
      });
      container.addEventListener('pointercancel', () => { drag = null; });
      container.addEventListener('wheel', event => {
        event.preventDefault();
        adapter.zoomBy(event.deltaY < 0 ? 0.5 : -0.5);
      }, { passive: false });

      resizeObserver = new ResizeObserver(() => {
        svg.setAttribute('viewBox', `0 0 ${container.clientWidth} ${container.clientHeight}`);
        labelsDirty = true;
        render();
      });
      resizeObserver.observe(container);
      labelsDirty = true;
      render();
    },
    setPreviews() {},
    setBirdseye() {},
    setAnchors(list) {
      anchors = list;
      layer.innerHTML = '';
      markerEls.clear();
      for (const anchor of anchors) {
        const el = buildMarker(anchor);
        markerEls.set(anchor.id, el);
        layer.appendChild(el);
      }
      labelsDirty = true;
      render();
    },
    updateAnchor(anchor) {
      const index = anchors.findIndex(a => a.id === anchor.id);
      if (index >= 0) anchors[index] = anchor; else anchors.push(anchor);
      const old = markerEls.get(anchor.id);
      const el = buildMarker(anchor);
      if (old) old.replaceWith(el); else layer.appendChild(el);
      markerEls.set(anchor.id, el);
      labelsDirty = true;
      render();
    },
    fitBounds() {
      center = { lng: (BAIYUN_BOUNDS.minLng + BAIYUN_BOUNDS.maxLng) / 2, lat: (BAIYUN_BOUNDS.minLat + BAIYUN_BOUNDS.maxLat) / 2 };
      zoom = 13;
      labelsDirty = true;
      render();
    },
    getZoom: () => zoom,
    getCenter: () => ({ lng: center.lng, lat: center.lat }),
    zoomBy(delta) {
      zoom = clampZoom(zoom + delta);
      labelsDirty = true;
      render();
    },
    setPicking(on) { container.classList.toggle('picking', on); },
    onPick(cb) { pickCb = cb; },
    onAnchorClick(cb) { anchorCb = cb; },
    // 非 MapLibre 底图没有可点的景点图层：保留空实现以维持适配器契约。
    onPlace() {},
    onError() {},
    focusAnchor(id) {
      const anchor = anchors.find(a => a.id === id);
      if (!anchor) return;
      center = { lng: anchor.lng, lat: anchor.lat };
      zoom = Math.max(zoom, 15);
      labelsDirty = true;
      render();
    },
    destroy() {
      resizeObserver?.disconnect();
      container.innerHTML = '';
    },
  };
  return adapter;
}