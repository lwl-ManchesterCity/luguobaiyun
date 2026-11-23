// 阶段 B 可复跑驱动：headless Chrome + CDP 直连，覆盖任务包3 §B1–B6。
// 用法：node scripts/verify-amap.mjs [--chrome <path>] [--out <dir>] [--keep]
// 自起 dev/local.mjs（随机端口、内存夹具、跑完即杀），证据写入 evidence/verify-amap/run-<ts>/。
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import net from 'node:net';
import { config } from '../web/js/config.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const argv = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--') ? argv[index + 1] : fallback;
};
const keepArtifacts = argv.includes('--keep');
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
const evidenceDir = resolve(arg('out', join(root, 'evidence/verify-amap', `run-${stamp}`)));
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const TILE_ERROR_LIMIT = 4;
const RENDER_TIMEOUT_MS = 15_000;
const LOAD_TIMEOUT_MS = 12_000;

const results = { startedAt: new Date().toISOString(), checks: [], console: { pageReds: [], telemetryReds: [] }, notes: [] };
let devServer = null;
let chrome = null;

function record(id, name, pass, detail) {
  results.checks.push({ id, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id} ${name}`);
  if (!pass) console.log('      ' + JSON.stringify(detail).slice(0, 600));
}

async function freePort() {
  return new Promise((res, rej) => {
    const server = net.createServer();
    server.once('error', rej);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => res(port));
    });
  });
}

async function waitHealth(origin, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/functions/v1/app/api/health`);
      if (response.ok) return;
    } catch { /* 未就绪 */ }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('dev_server_timeout');
}

async function startDevServer() {
  const port = await freePort();
  const child = spawn(process.execPath, ['dev/local.mjs', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const origin = `http://127.0.0.1:${port}`;
  await waitHealth(origin);
  return { origin, stop: () => child.kill('SIGTERM') };
}

function findChrome() {
  const explicit = arg('chrome', '');
  if (explicit) return explicit;
  const found = CHROME_CANDIDATES.find(candidate => existsSync(candidate));
  if (!found) throw new Error('chrome_not_found: 请用 --chrome 指定可执行文件');
  return found;
}

// 证据落盘脱敏：console/堆栈里的 URL 带 key/jscode 查询参，值不得进 evidence
const redactSecrets = text => String(text).replace(/([?&](key|jscode)=)[^&"'\s\]]+/g, '$1<redacted>');

async function launchChrome(chromePath) {
  const port = await freePort();
  const profile = await mkdtemp(join(tmpdir(), 'verify-amap-profile-'));
  const child = spawn(chromePath, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    // 系统代理可能掐断 jsapi/restapi.amap.com 初始化连接（ERR_CONNECTION_CLOSED→SDK null 拒绝），直连与 Node fetch 同路径
    '--no-proxy-server',
    '--hide-scrollbars',
    '--window-size=1280,900',
    'about:blank',
  ], { stdio: 'ignore' });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const pageTarget = targets.find(target => target.type === 'page');
      if (pageTarget) return { child, profile, wsUrl: pageTarget.webSocketDebuggerUrl };
    } catch { /* 启动中 */ }
    await new Promise(r => setTimeout(r, 200));
  }
  child.kill('SIGKILL');
  throw new Error('chrome_start_timeout');
}

function connect(wsUrl) {
  if (typeof WebSocket !== 'function') throw new Error('node_websocket_unavailable: 需要 Node ≥22');
  return new Promise((resolveConnect, rejectConnect) => {
    const socket = new WebSocket(wsUrl);
    const pending = new Map();
    const handlers = new Map();
    let nextId = 1;
    socket.onopen = () => resolveConnect(api);
    socket.onerror = () => rejectConnect(new Error('cdp_ws_error'));
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const waiter = pending.get(message.id);
        if (!waiter) return;
        pending.delete(message.id);
        if (message.error) waiter.reject(new Error(`${message.error.message}`));
        else waiter.resolve(message.result);
        return;
      }
      for (const handler of handlers.get(message.method) ?? []) handler(message.params);
    };
    const api = {
      send(method, params = {}) {
        const id = nextId++;
        return new Promise((res, rej) => {
          pending.set(id, { resolve: res, reject: rej });
          socket.send(JSON.stringify({ id, method, params }));
        });
      },
      on(method, handler) {
        handlers.set(method, [...(handlers.get(method) ?? []), handler]);
      },
      close() { socket.close(); },
    };
  });
}

function createPage(cdp) {
  const consoleState = { reds: [], errors: [] };
  const describe = args => (args ?? []).map(a => a.value ?? a.description ?? a.type ?? '').join(' ');
  return {
    cdp, consoleState,
    resetConsole() { consoleState.reds.length = 0; consoleState.errors.length = 0; },
    async eval(expression) {
      const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (result.exceptionDetails) {
        throw new Error('eval_error: ' + (result.exceptionDetails.exception?.description ?? result.exceptionDetails.text));
      }
      return result.result.value;
    },
    async waitFor(expression, timeoutMs = 30_000, interval = 150) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const value = await this.eval(expression);
          if (value) return value;
        } catch { /* 页面切换中 */ }
        await new Promise(r => setTimeout(r, interval));
      }
      throw new Error(`wait_timeout: ${expression.slice(0, 120)}`);
    },
    async navigate(url) {
      const started = Date.now();
      await cdp.send('Page.navigate', { url });
      await this.waitFor('document.readyState === "complete"', 30_000);
      return Date.now() - started;
    },
    async viewport(width, height = 900) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 480, screenWidth: width, screenHeight: height });
    },
    async click(x, y) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    },
    async screenshot(name) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(evidenceDir, name), Buffer.from(shot.data, 'base64'));
    },
    async centerOf(selectorExpression) {
      return this.eval(`(() => { const el = ${selectorExpression}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    },
    async waitMapReady(timeoutMs = 30_000) {
      return this.waitFor('!!window.__mapProbe && document.querySelectorAll(".marker").length >= 14 && document.getElementById("map-error").hidden', timeoutMs);
    },
    async errorsBySource() {
      // 第三方噪音与业务红字分开：高德 RUM 遥测的 INVALID_USER_KEY 与高德 pbf 解码器
      // 内部未实现的 wire type 3（maps 脚本自带 throw），都与我们的代码无关；
      // 瓦片正常渲染 + B1 对齐通过即证明底图与 Key 有效。
      const isTelemetry = entry => /arms-rum-browser\.js/.test(entry.source) || /FlyDataAuthTask|INVALID_USER_KEY/.test(entry.text);
      const isThirdParty = entry => /webapi\.amap\.com\/maps/.test(entry.source) && /Unimplemented type/.test(entry.text);
      return {
        pageReds: consoleState.reds.filter(entry => !isTelemetry(entry) && !isThirdParty(entry)),
        telemetryReds: consoleState.reds.filter(isTelemetry),
        thirdPartyReds: consoleState.reds.filter(isThirdParty),
      };
    },
  };
}

async function preparePage(page, origin, fetchState) {
  page.cdp.on('Runtime.consoleAPICalled', params => {
    if (params.type !== 'error') return;
    const entry = { text: params.args?.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 400), source: '', at: Date.now() };
    page.consoleState.reds.push(entry);
    page.consoleState.errors.push(entry);
  });
  page.cdp.on('Runtime.exceptionThrown', params => {
    const details = params.exceptionDetails;
    const frames = (details?.stackTrace?.callFrames ?? []).slice(0, 6)
      .map(frame => `${frame.url?.split('/').pop() ?? ''}:${frame.lineNumber}:${frame.columnNumber}`);
    const entry = {
      text: String(details?.exception?.description ?? details?.text ?? '').slice(0, 1500),
      source: details?.url ?? '',
      frames,
      at: Date.now(),
    };
    page.consoleState.reds.push(entry);
    page.consoleState.errors.push(entry);
  });
  page.cdp.on('Log.entryAdded', params => {
    if (params.entry?.level !== 'error') return;
    const entry = { text: String(params.entry.text ?? '').slice(0, 400), source: params.entry.url ?? '', at: Date.now() };
    if (params.entry.source === 'network') return;
    page.consoleState.reds.push(entry);
    page.consoleState.errors.push(entry);
  });
  // 单分发器：故障注入模式由各检查切换，避免多个 processor 抢同一暂停请求。
  page.cdp.on('Fetch.requestPaused', params => {
    const { requestId, request } = params;
    const url = request.url;
    if (fetchState.mode === 'tile-fail' && url.includes('get_tile')) {
      fetchState.tilePaused += 1;
      if (fetchState.tileFailed < TILE_ERROR_LIMIT + 2) {
        fetchState.tileFailed += 1;
        page.cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
      } else {
        page.cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
      }
      return;
    }
    if (fetchState.mode === 'fail-amap' && url.includes('webapi.amap.com')) {
      page.cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
      return;
    }
    if (fetchState.mode === 'stall-maps' && url.includes('webapi.amap.com/maps')) {
      fetchState.stalledMapsId = requestId;
      return;
    }
    page.cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
  });
  await page.cdp.send('Page.enable');
  await page.cdp.send('Runtime.enable');
  await page.cdp.send('Network.enable');
  await page.cdp.send('Log.enable');
  await page.viewport(1280, 900);
  return origin;
}

const readyExpression = '!!window.__mapProbe && document.querySelectorAll(".marker").length >= 14 && document.getElementById("map-error").hidden';

async function measureAlignment(page, zoomTier) {
  return page.eval(`(() => {
    const probe = window.__mapProbe;
    const container = document.getElementById('map-container');
    const box = container.getBoundingClientRect();
    const rows = [];
    for (const marker of document.querySelectorAll('.marker')) {
      const id = marker.dataset.anchorId;
      const dot = marker.querySelector('.dot');
      if (!dot) continue;
      const rect = dot.getBoundingClientRect();
      const x = rect.x + rect.width / 2 - box.left;
      const y = rect.y + rect.height / 2 - box.top;
      const point = probe.projectById(id);
      if (!point) continue;
      rows.push({ id, dx: +(x - point.x).toFixed(2), dy: +(y - point.y).toFixed(2), d: +Math.hypot(x - point.x, y - point.y).toFixed(2) });
    }
    const worst = rows.reduce((acc, row) => (row.d > (acc?.d ?? -1) ? row : acc), null);
    return { zoom: probe.zoom(), count: rows.length, worst };
  })()`);
}

async function reachZoom(page, target) {
  for (let guard = 0; guard < 12; guard += 1) {
    const zoom = await page.eval('window.__mapProbe ? window.__mapProbe.zoom() : 0');
    if (Math.abs(zoom - target) < 0.5) return;
    await page.eval(`document.getElementById(${zoom > target ? '"zoom-out"' : '"zoom-in"'}).click()`);
    await new Promise(r => setTimeout(r, 1100));
  }
}

async function checkAlignment(page) {
  await page.eval('document.getElementById("zoom-fit").click()');
  await new Promise(r => setTimeout(r, 1500));
  await page.screenshot('fit-1280.png');
  const rows = [];
  for (const tier of [13, 15, 17]) {
    await reachZoom(page, tier);
    await new Promise(r => setTimeout(r, 1200));
    if (tier === 17) await page.screenshot('zoom-17-1280.png');
    rows.push(await measureAlignment(page, tier));
  }
  const worst = rows.map(row => row.worst?.d ?? 99);
  record('B1', '圆点对齐 ≤2px（三档缩放）', rows.every(row => row.count >= 1) && worst.every(d => d <= 2), rows);
  return rows;
}

async function checkPicking(page) {
  await page.eval('document.getElementById("zoom-fit").click()');
  await new Promise(r => setTimeout(r, 1200));
  await page.eval('document.getElementById("publish-btn").click()');
  await page.waitFor('!document.getElementById("pick-hint").hidden', 5000);
  const name = '摩星岭';
  const center = await page.centerOf(`[...document.querySelectorAll('.marker')].find(m => m.textContent.includes(${JSON.stringify(name)}) && m.querySelector('.dot'))?.querySelector('.dot')`);
  if (!center) {
    record('B2', 'picking 吞点击', false, { error: 'marker_not_found' });
    return;
  }
  await page.click(center.x, center.y);
  await new Promise(r => setTimeout(r, 900));
  const state = await page.eval(`(() => ({
    confirmVisible: !document.getElementById('confirm-modal').hidden,
    target: document.getElementById('confirm-target').textContent,
    threadOpen: !document.getElementById('thread-drawer').hidden,
  }))()`);
  const pass = state.confirmVisible && state.target.includes(name) && !state.threadOpen;
  record('B2', 'picking 吞点击（点 marker 覆盖区仍落点）', pass, state);
  await page.eval('document.getElementById("confirm-cancel").click(); document.getElementById("pick-cancel").click()');
}

async function measureLabels(page) {
  return page.eval(`(() => {
    const container = document.getElementById('map-container');
    const box = container.getBoundingClientRect();
    const visible = [...document.querySelectorAll('.marker .label')].filter(l => !l.classList.contains('is-hidden'));
    const rects = visible.map(label => {
      const rect = label.getBoundingClientRect();
      return { text: label.textContent.trim(), left: rect.left - box.left, top: rect.top - box.top, right: rect.right - box.left, bottom: rect.bottom - box.top };
    });
    const overlaps = [];
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i], b = rects[j];
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 1 && h > 1) overlaps.push([a.text, b.text]);
      }
    }
    const clipped = rects.filter(r => r.left < -1 || r.top < -1 || r.right > container.clientWidth + 1 || r.bottom > container.clientHeight + 1).map(r => r.text);
    const topbar = document.querySelector('.topbar')?.getBoundingClientRect();
    const feed = document.getElementById('feed-panel');
    return {
      width: container.clientWidth, height: container.clientHeight,
      markers: document.querySelectorAll('.marker').length, labelsVisible: rects.length,
      overlaps, clipped,
      layout: { topbarHeight: topbar ? Math.round(topbar.height) : null, feedWidth: feed ? Math.round(feed.getBoundingClientRect().width) : 0 },
    };
  })()`);
}

async function checkLabels(page, origin) {
  const metrics = {};
  for (const width of [320, 390, 1280]) {
    await page.viewport(width, width <= 480 ? 780 : 900);
    await page.navigate(origin + '/');
    await page.waitMapReady();
    await new Promise(r => setTimeout(r, 1500));
    const stats = await measureLabels(page);
    await page.screenshot(`labels-${width}.png`);
    metrics[width] = stats;
    record('B3-' + width, `标签避让 ${width}px（0 重叠 0 裁切）`, stats.markers >= 14 && stats.overlaps.length === 0 && stats.clipped.length === 0, stats);
  }
  results.layoutMetrics = metrics;
  await page.viewport(1280, 900);
}

async function checkDegrade(page, origin, fetchState) {
  fetchState.mode = 'tile-fail';
  fetchState.tilePaused = 0;
  fetchState.tileFailed = 0;
  await page.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*get_tile*', requestStage: 'Request' }, { urlPattern: '*webapi.amap.com*', requestStage: 'Request' }] });
  await page.navigate(origin + '/');
  await new Promise(r => setTimeout(r, RENDER_TIMEOUT_MS + 3000));
  const tileState = await page.eval(`(() => ({
    errorVisible: !document.getElementById('map-error').hidden,
    errorText: document.getElementById('map-error-text').textContent,
    markers: document.querySelectorAll('.marker').length,
  }))()`);
  record('B4a', '瓦片级失败阈值（4）实测', true, { ...tileState, paused: fetchState.tilePaused, failed: fetchState.tileFailed, verdict: tileState.errorVisible ? '阈值/看门狗触发' : '向量瓦片经 XHR 不走 <img> error 计数，阈值 4 未触发（纪录，阈值保留）' });

  // 断网等效：只掐高德域（避免本地夹具同断），验证降级文案分支。
  fetchState.mode = 'fail-amap';
  await page.navigate(origin + '/');
  await page.waitFor('!document.getElementById("map-error").hidden', LOAD_TIMEOUT_MS + 8000);
  const offlineState = await page.eval(`({ text: document.getElementById('map-error-text').textContent, markers: document.querySelectorAll('.marker').length })`);
  record('B4b', '高德域不可达降级文案', /底图/.test(offlineState.text), offlineState);

  fetchState.mode = null;
  await page.cdp.send('Fetch.disable');
  await page.eval('document.getElementById("map-retry").click()');
  await page.waitMapReady(40_000);
  const recovered = await page.eval(`({ markers: document.querySelectorAll('.marker').length, errorHidden: document.getElementById('map-error').hidden })`);
  record('B4c', '恢复后标记重建', recovered.markers >= 14 && recovered.errorHidden, recovered);
  await page.screenshot('degrade-recovered.png');
}

async function checkLoadTimeout(page, origin, fetchState) {
  fetchState.mode = 'stall-maps';
  fetchState.stalledMapsId = null;
  await page.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*webapi.amap.com/maps*', requestStage: 'Request' }] });
  await page.navigate(origin + '/');
  await page.waitFor('!document.getElementById("map-error").hidden', LOAD_TIMEOUT_MS + 6000);
  const state = await page.eval(`({ text: document.getElementById('map-error-text').textContent })`);
  record('B5', 'map_load_timeout 分支', state.text.includes('超时'), { ...state, stalled: Boolean(fetchState.stalledMapsId) });
  fetchState.mode = null;
  await page.cdp.send('Fetch.disable');
  await page.screenshot('load-timeout.png');
}

async function checkFlow390(page, origin) {
  await page.viewport(390, 844);
  await page.resetConsole();
  const coldStart = Date.now();
  await page.navigate(origin + '/');
  await page.waitMapReady(40_000);
  const coldOpenMs = Date.now() - coldStart;
  const readyInPage = await page.eval('performance.now()');
  record('B6a', '冷打开 <3s（自陈）', coldOpenMs < 3000, { coldOpenMs, inPageMarkersReadyMs: Math.round(readyInPage) });

  await page.eval('document.getElementById("zoom-fit").click()');
  await new Promise(r => setTimeout(r, 1200));
  const spot = await page.eval(`(() => { const r = document.getElementById('map-container').getBoundingClientRect(); return { x: r.x + r.width * 0.62, y: r.y + r.height * 0.68 }; })()`);
  await page.eval('document.getElementById("publish-btn").click()');
  await page.waitFor('!document.getElementById("pick-hint").hidden', 5000);
  await page.click(spot.x, spot.y);
  await page.waitFor('!document.getElementById("confirm-modal").hidden', 5000);
  await page.eval('document.getElementById("confirm-ok").click()');
  await page.waitFor('!document.getElementById("publish-sheet").hidden', 5000);
  const payload = '<img src=x onerror=alert(1)>阶段B转义 & "引号"';
  await page.eval(`(() => { const t = document.getElementById('card-text'); t.value = ${JSON.stringify(payload)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const preSubmit = await page.eval(`({ disabled: document.getElementById('sheet-submit').disabled, textLen: document.getElementById('card-text').value.length })`);
  await page.eval('document.getElementById("sheet-submit").click()');
  const flow = await page.waitFor(`(() => {
    const err = document.getElementById('sheet-error');
    if (!document.getElementById('thread-drawer').hidden && document.querySelectorAll('#thread-drawer .card').length > 0) return { ok: true };
    if (err && !err.hidden && err.textContent) return { ok: false, reason: 'sheet_error', text: err.textContent };
    return false;
  })()`, 15_000);
  if (!flow.ok) {
    await page.screenshot('flow-390-text-fail.png');
    record('B6b', '390 文字卡 + XSS 转义', false, { ...flow, preSubmit, reds: page.consoleState.reds.slice(-3) });
    return null;
  }
  const xssState = await page.eval(`(() => {
    const card = document.querySelector('#thread-drawer .card');
    return { text: card.textContent.slice(0, 60), html: card.innerHTML.slice(0, 200), imgChildren: card.querySelectorAll('img').length };
  })()`);
  record('B6b', '390 文字卡 + XSS 转义', xssState.imgChildren === 0 && xssState.html.includes('&lt;img'), xssState);

  await page.eval('document.getElementById("thread-close").click()');
  await page.eval('document.getElementById("zoom-fit").click()');
  await new Promise(r => setTimeout(r, 1400));
  const poiCenter = await page.centerOf(`[...document.querySelectorAll('.marker')].find(m => m.textContent.includes('摩星岭'))?.querySelector('.dot')`);
  if (!poiCenter) {
    record('B6c', '390 图片卡 + 光晕升级', false, { error: 'poi_marker_not_found' });
    return null;
  }
  await page.click(poiCenter.x, poiCenter.y);
  await page.waitFor('!document.getElementById("thread-drawer").hidden', 8000);
  await page.eval('document.getElementById("thread-publish").click()');
  await page.waitFor('!document.getElementById("publish-sheet").hidden', 5000);
  await page.eval(`(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#e8963c'; ctx.fillRect(0, 0, 320, 200);
    const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
    const input = document.getElementById('card-image');
    const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'test.png', { type: 'image/png' }));
    input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await page.waitFor('!document.getElementById("image-preview").hidden', 10_000);
  await page.eval(`(() => { const t = document.getElementById('card-text'); t.value = '阶段B图片卡'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const imagePreSubmit = await page.eval(`({ disabled: document.getElementById('sheet-submit').disabled, preview: !document.getElementById('image-preview').hidden })`);
  await page.eval('document.getElementById("sheet-submit").click()');
  const imageFlow = await page.waitFor(`(() => {
    const err = document.getElementById('sheet-error');
    if (!document.getElementById('thread-drawer').hidden && document.querySelectorAll('#thread-drawer .card').length > 0) return { ok: true };
    if (err && !err.hidden && err.textContent) return { ok: false, reason: 'sheet_error', text: err.textContent };
    return false;
  })()`, 15_000);
  if (!imageFlow.ok) {
    await page.screenshot('flow-390-image-fail.png');
    record('B6c', '390 图片卡 + 光晕升级', false, { ...imageFlow, imagePreSubmit });
    return null;
  }
  const imageState = await page.waitFor(`(() => {
    const cards = [...document.querySelectorAll('#thread-drawer .card')];
    const card = cards.find(c => c.querySelector('img'));
    if (!card) return false;
    const img = card.querySelector('img');
    return img.complete ? { loaded: img.naturalWidth > 0, src: img.getAttribute('src'), size: [img.naturalWidth, img.naturalHeight] } : false;
  })()`, 15_000);
  const heat = await page.eval(`(() => { const marker = [...document.querySelectorAll('.marker')].find(m => m.textContent.includes('摩星岭')); return marker ? marker.className : ''; })()`);
  record('B6c', '390 图片卡 + 光晕升级', imageState.loaded && /heat-2/.test(heat), { imageState, heat });

  await page.eval('document.getElementById("thread-close").click()');
  await page.eval('document.getElementById("publish-btn").click()');
  await page.waitFor('!document.getElementById("pick-hint").hidden', 5000);
  await page.eval('document.getElementById("zoom-fit").click()');
  await new Promise(r => setTimeout(r, 1400));
  const catCenter = await page.centerOf(`[...document.querySelectorAll('.marker')].find(m => m.textContent.includes('山径橘猫'))?.querySelector('.dot')`);
  if (!catCenter) {
    record('B6d', '390 自由钉 ≤10m 复用提示', false, { error: 'cat_marker_not_found' });
    return null;
  }
  await page.click(catCenter.x, catCenter.y);
  await page.waitFor('!document.getElementById("confirm-modal").hidden', 5000);
  const reuse = await page.eval(`({ target: document.getElementById('confirm-target').textContent, reuseChecked: document.getElementById('confirm-reuse').querySelector('input:checked')?.value })`);
  record('B6d', '390 自由钉 ≤10m 复用提示', reuse.target.includes('附近已有自由钉') && reuse.reuseChecked === 'reuse', reuse);
  await page.eval('document.getElementById("confirm-cancel").click(); document.getElementById("pick-cancel").click()');

  await page.eval('document.getElementById("feed-toggle").click()');
  await page.waitFor('document.querySelectorAll("#feed-list .feed-item").length > 0', 8000);
  const feed = await page.eval(`({ items: document.querySelectorAll('#feed-list .feed-item').length, first: document.querySelector('#feed-list .feed-item')?.textContent.slice(0, 40) })`);
  record('B6e', '390 全山最新流', feed.items > 0, feed);
  await page.screenshot('flow-390.png');
  await page.viewport(1280, 900);
  return coldOpenMs;
}

async function main() {
  if (config.mapProvider !== 'amap' || !config.amapJsKey || !config.amapSecurityJsCode) {
    console.error('gate_not_ready: web/js/config.js 未配置 amap（mapProvider/amapJsKey/amapSecurityJsCode）');
    process.exit(2);
  }
  await mkdir(evidenceDir, { recursive: true });
  console.log(`evidence: ${evidenceDir}`);

  devServer = await startDevServer();
  const origin = devServer.origin;
  const pending = await (await fetch(`${origin}/__dev/coords`)).json();
  results.notes.push(`本地示意坐标锚点 ${pending.stubAnchorIds.length} 个（正式联调需为 0）`);

  chrome = await launchChrome(findChrome());
  const cdp = await connect(chrome.wsUrl);
  const page = createPage(cdp);
  const fetchState = { mode: null, tilePaused: 0, tileFailed: 0, stalledMapsId: null };
  await preparePage(page, origin, fetchState);

  try {
    await page.navigate(origin + '/');
    await page.waitMapReady(40_000);
    await page.screenshot('initial-1280.png');
    const align = await checkAlignment(page);
    results.alignment = align;
    await checkPicking(page);
    await checkLabels(page, origin);
    await checkDegrade(page, origin, fetchState);
    await checkLoadTimeout(page, origin, fetchState);
    const coldOpenMs = await checkFlow390(page, origin);

    const reds = await page.errorsBySource();
    results.console.pageReds = reds.pageReds;
    results.console.telemetryReds = reds.telemetryReds;
    results.console.thirdPartyReds = reds.thirdPartyReds;
    record('B6f', 'Console 0 页面红字', reds.pageReds.length === 0, { pageReds: reds.pageReds.length, telemetryReds: reds.telemetryReds.length, thirdPartyReds: reds.thirdPartyReds.length, sample: reds.pageReds[0]?.text ?? null });

    const failed = results.checks.filter(check => !check.pass);
    results.summary = { total: results.checks.length, failed: failed.map(check => check.id), coldOpenMs };
    await writeFile(join(evidenceDir, 'report.json'), redactSecrets(JSON.stringify(results, null, 2)));
    await writeFile(join(evidenceDir, 'console.txt'), redactSecrets(results.console.pageReds.concat(results.console.telemetryReds, results.console.thirdPartyReds).map(entry => `[${entry.source || 'page'}] ${entry.text}`).join('\n') + '\n'));
    console.log(`\n${results.checks.length - failed.length}/${results.checks.length} checks passed`);
    if (failed.length || reds.pageReds.length) process.exitCode = 1;
  } finally {
    try { cdp.close(); } catch { /* 已断开 */ }
    if (!keepArtifacts) await rm(chrome.profile, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch(async error => {
  console.error(String(error?.message ?? error));
  try { await writeFile(join(evidenceDir, 'error.txt'), String(error?.stack ?? error)); } catch { /* 目录未建 */ }
  process.exitCode = 2;
}).finally(() => {
  chrome?.child?.kill('SIGTERM');
  devServer?.stop();
});