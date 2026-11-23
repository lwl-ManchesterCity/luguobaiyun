import { BAIYUN_BOUNDS } from '../geo.js';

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
</g>
<g fill="#94a297" font-size="15" opacity="0.5" font-family="sans-serif">
  <text x="255" y="336" text-anchor="middle">黄婆洞水库</text>
  <text x="560" y="415" text-anchor="middle">摩星岭</text>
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
    for (const anchor of anchors) {
      const el = markerEls.get(anchor.id);
      if (!el) continue;
      const { x, y } = toScreen(anchor.lng, anchor.lat);
      el.style.left = x + 'px';
      el.style.top = y + 'px';
    }
  }

  function buildMarker(anchor) {
    const el = document.createElement('div');
    el.className = `marker ${anchor.kind === 'free' ? 'free' : 'poi'} ${heatTier(anchor.cardCount)}`;
    const glow = document.createElement('span');
    glow.className = 'glow';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.appendChild(glow);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = anchor.name;
    el.append(dot, label);
    el.addEventListener('click', event => {
      event.stopPropagation();
      anchorCb?.(anchor.id);
    });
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
        pickCb?.(toLngLat(event.clientX - rect.left, event.clientY - rect.top));
      });
      container.addEventListener('wheel', event => {
        event.preventDefault();
        adapter.zoomBy(event.deltaY < 0 ? 0.5 : -0.5);
      }, { passive: false });

      resizeObserver = new ResizeObserver(() => {
        svg.setAttribute('viewBox', `0 0 ${container.clientWidth} ${container.clientHeight}`);
        render();
      });
      resizeObserver.observe(container);
      render();
    },
    setAnchors(list) {
      anchors = list;
      layer.innerHTML = '';
      markerEls.clear();
      for (const anchor of anchors) {
        const el = buildMarker(anchor);
        markerEls.set(anchor.id, el);
        layer.appendChild(el);
      }
      render();
    },
    updateAnchor(anchor) {
      const index = anchors.findIndex(a => a.id === anchor.id);
      if (index >= 0) anchors[index] = anchor; else anchors.push(anchor);
      const old = markerEls.get(anchor.id);
      const el = buildMarker(anchor);
      if (old) old.replaceWith(el); else layer.appendChild(el);
      markerEls.set(anchor.id, el);
      render();
    },
    fitBounds() {
      center = { lng: (BAIYUN_BOUNDS.minLng + BAIYUN_BOUNDS.maxLng) / 2, lat: (BAIYUN_BOUNDS.minLat + BAIYUN_BOUNDS.maxLat) / 2 };
      zoom = 13;
      render();
    },
    getZoom: () => zoom,
    zoomBy(delta) {
      zoom = Math.min(19, Math.max(12, zoom + delta));
      render();
    },
    setPicking(on) { container.classList.toggle('picking', on); },
    onPick(cb) { pickCb = cb; },
    onAnchorClick(cb) { anchorCb = cb; },
    focusAnchor(id) {
      const anchor = anchors.find(a => a.id === id);
      if (!anchor) return;
      center = { lng: anchor.lng, lat: anchor.lat };
      zoom = Math.max(zoom, 15);
      render();
    },
    destroy() {
      resizeObserver?.disconnect();
      container.innerHTML = '';
    },
  };
  return adapter;
}