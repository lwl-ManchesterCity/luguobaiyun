# P2-D3 验证报告 —— D9 返工（最近圆心命中）+ amap 适配器

日期：2026-11-23。范围：任务包 2（中枢验收发现的 D9 返工、amap 适配器实现与瓦片失败降级）。只本地，未做任何云端操作；未做真 Key 联调、未取 POI 坐标、未做种子注入。

## 1. D9 复现与修复

### 1.1 修复前（`evidence/d9-before-fix-p2d3.txt`）

真实指针点「摩星岭」圆点圆心，三档视口**全部打开错钉**：

| 视口 | 两钉圆心间距 | 点击摩星岭圆心 → 打开 |
| --- | --- | --- |
| 320×568 | 10.2px | 无名角落 #4 ❌ |
| 390×844 | 15.6px | 无名角落 #4 ❌ |
| 1280×800 | 15.1px | 无名角落 #4 ❌ |

根因与中枢结论一致：D7 把可点区扩到约 40px（`.dot::after { inset: -13px }`）后，邻钉热区互相覆盖；分发用 `document.elementFromPoint` 取 DOM 最上层元素，DOM 顺序在后的自由钉抢走点击。

### 1.2 修复

- 新增纯函数模块 `web/js/map/hit-test.js`：`nearestCenter`（最近圆心，同距 POI 优先、再按 id 稳定）、`resolvePointer`（落钉模式直接返回 `pick`）、`planLabels`（标签避让）、`labelPriority`、`dotBox`、`rectsOverlap`。无 DOM 依赖，stub 与 amap 共用。
- `stub-map.js`：`pointerup` 改为先取屏幕圆心表（含标签矩形），再 `resolvePointer`；命中就开线程，未命中且非落钉模式则丢弃（不再把普通点击当落点）。
- `amap-map.js`：不依赖 AMap 自身的 marker 命中，`map.on('click')` 与 `marker.on('click')` 统一走 `resolvePointer`（同一次点击 120ms 去重），像素来自 `event.pixel` 或 `lngLatToContainer`。

### 1.3 修复后回归（`evidence/d9-regression-report-p2d3.json`）

在干净夹具上注入一枚与摩星岭低缩放重叠的自由钉「回归邻钉」（`lng 113.307 / lat 23.18435`，写入 zoom=16 避免吸附），三档共 9 次真实指针点击：

| 视口 | 两钉圆心间距 | 点摩星岭圆心 | 点邻钉圆心 | 点摩星岭标签下半部 | 落钉模式点摩星岭圆心 |
| --- | --- | --- | --- | --- | --- |
| 390×844 | 15.0px | 摩星岭 ✅ | 回归邻钉 ✅ | 摩星岭 ✅（距圆心 27.6px） | 摩星岭（命名景点）✅ |
| 320×568 | 9.7px | 摩星岭 ✅ | 回归邻钉 ✅ | 摩星岭 ✅（27.6px） | 摩星岭（命名景点）✅ |
| 1280×800 | 13.9px | 摩星岭 ✅ | 回归邻钉 ✅ | 摩星岭 ✅（29.2px） | 摩星岭（命名景点）✅ |

9/9 通过；三档 0 console error。落钉模式未受命中改动影响（`resolvePointer` 在 picking 下直接返回落点，单测 `落钉模式：即使正落在圆心也按坐标落点` 固定该行为）。

## 2. 返工中额外修掉的一处新缺陷

改「最近圆心」后，标签文字下半部分点不动了：标签在圆点下方 9px 起、高约 22px，标签中心距圆心恰好 20px、底边 31px，落在热区外 → 点击被丢弃（实测 390：点标签顶部开线程、点底部与左缘无反应）。

处理：标签矩形纳入命中（`nearestCenter` 的候选可带 `label` 矩形，命中记作该钉）。安全性由标签避让保证——标签在占位时已让开别人看得见的圆点，不会出现「标签盖住邻钉圆心」的情况。单测覆盖：标签内命中、标签在两钉之间时仍不抢邻钉圆心。

## 3. 标签避让半径：任务包 §2.4 自查结论

任务包问「他人圆点占位是否也该用同一热区半径」。实测扫了 5 档（同一份 15 钉数据）：

| 占位半径 | 8px | 10px | 12px | 14px | 20px（触控半径） |
| --- | --- | --- | --- | --- | --- |
| 320 显示标签 | 8 | 8 | 7 | 7 | **4** |
| 390 显示标签 | 11 | 11 | 11 | 10 | **9** |
| 1280 显示标签 | 12 | 12 | 12 | 12 | 12 |

结论：**不用同一个半径**。触控半径 20px 里有 13px 是看不见的（圆点视觉 14px + `inset:-13px` 的扩展区），拿它当视觉禁区会让 320px 下的地图只剩 4 个标签。故占位取 `LABEL_CLEARANCE_PX = 10`（可见圆点半径 7px + 3px 呼吸位），与点击半径的关系写进模块注释和单测（`LABEL_CLEARANCE_PX < HIT_RADIUS_PX`）。

代价核对：三档标签显示量与修复前**完全一致**（14 钉时 8/11/12，`responsive-report-p2d2.json` → `p2d3.json` 逐档相同），0 重叠、0 裁切。即修 D9 与统一口径没有牺牲可读性。

## 4. amap 适配器交付

| 要求 | 实现 |
| --- | --- |
| JS API v2 加载 | `buildAmapScriptUrl(key)`；`loadAmap` 12s 超时，失败分 `map_load_failed` / `map_load_timeout` |
| securityJsCode | `applySecurityConfig(window, code)` 写入 `window._AMapSecurityConfig`，留空则不写 |
| GCJ-02 零转换 | 落点、marker、`lngLatToContainer`、`containerToLngLat` 全部原样透传，无任何坐标偏移代码 |
| 圆点对齐 | `anchor:'top-center'` + 内容 `translateY(calc(var(--dot) / -2))`，与 stub 的 `--dot` 同源 |
| 标签避让（屏幕坐标） | `layoutLabels()`：`lngLatToContainer` 投影 + 复用 `planLabels`（AMap 无碰撞 API）；`complete` / `zoomend` / `moveend` / ResizeObserver 触发 |
| zoom 档与 stub 一致 | `clampZoom`（`web/js/geo.js`）双向共用，档位 12–19；吸附半径仍由 `resolveTarget` 的 `snapRadiusMeters` 决定 |
| fitBounds 到 POI 集合 | `poiBounds(anchors)` 取命名景点包围盒，无 POI 退回白云山整体 |
| 瓦片级失败降级 | 容器内 `<img>` 捕获阶段报错计数（阈值 4）→ `tile_load_failed`；首屏 `complete` 看门狗 15s → `map_render_timeout`；`init` 等首屏完成才 resolve；`map-error` 遮罩分文案 + 重试重建适配器与标记 |
| 契约一致 | 单测断言 `createStubMap()` 与 `createAmapMap()` 方法集完全相同（含新增 `onError`） |

### 4.1 降级路径实测（无真 Key，注入假 `window.AMap`）

证据：`evidence/amap-degrade-report-p2d3.txt` + 3 张截图。

| 场景 | 结果 |
| --- | --- |
| 瓦片 `<img>` 连续 404（5 次） | 0.9s 内出遮罩「底图瓦片加载失败」；点重试 → 新建地图实例（`maps=2`），遮罩保持「正在重新加载底图…」，不会先白屏再报错 |
| 首屏永不 `complete` | 15s 看门狗触发「底图渲染超时」；重试后遮罩持续显示加载态 |
| `config.amapJsKey` 为空 | `init` 立即抛 `amap_key_required` → 遮罩「底图未配置 Key」，无网络请求、0 console error |

## 5. 回归：三档分辨率与全链路（stub 模式）

`evidence/responsive-report-p2d3.json` + 20 张截图，与 P2-D2 基线逐项对比：

| 指标 | 320×568 | 390×844 | 1280×800 |
| --- | --- | --- | --- |
| 顶栏 / 地图高 | 61.8 / 506.2 | 66.6 / 777.4 | 80.7 / 719.3（宽 960） |
| 横向溢出 / 裁切 / 标签重叠 | 无 / 0 / 0 | 无 / 0 / 0 | 无 / 0 / 0 |
| 抽屉 / sheet / 最新流 | 全屏 / bottomGap 0 / 浮层 | 全屏 / 0 / 浮层 | 440 侧栏 / 0 / 常驻 |
| console error | 0 | 0 | 0 |

390 全链路：点圆点 → 「摩星岭（命名景点）」→ 文字卡与图片卡均入线程、光晕 heat-1→heat-2、最新流置顶、XSS 转义 0 个子 img、图片卡 `naturalWidth > 0`。

单测：**58/58 通过**（`evidence/unit-tests-p2d3.txt`），新增 18 项。

## 6. 等待作者完成的步骤（本包只列不做）

1. `web/js/config.js` 填 `amapJsKey`、`amapSecurityJsCode`，把 `mapProvider` 改为 `'amap'`（两个都是前端公开值，靠域名白名单防盗用）。
2. 终端执行 `AMAP_WEB_KEY=<Web 服务 Key> node scripts/poi-search.mjs` 写回 `data/pois.json`（Web 服务 Key 不进仓库、不进聊天）。
3. 高德后台绑站点域名白名单（公开发布前必须完成）。

## 7. 偏离与未覆盖

- **偏离 A**：标签避让半径取 10px 而非与点击同半径 20px，理由与数据见 §3。
- **偏离 B**：命中逻辑增加「标签矩形内算该钉」，属修 D9 的必要配套（否则标签半区点不动），见 §2。
- **偏离 C**：`init` 改为等待首屏 `complete`（最长 15s）。副作用是 stub 与 amap 的 `init` 语义从「实例就绪」变为「首屏就绪」；stub 无此概念，立即 resolve。
- **未覆盖 1**：真 Key 联调。圆点对齐（`anchor:'top-center'` 在真实 AMap 的落位）、标签避让在真实瓦片下的观感、picking 模式下 marker 是否吞掉地图点击，均需真图复核（任务包 3）。
- **未覆盖 2**：瓦片错误阈值 4 是按「一屏瓦片数十张」估的经验值，弱网下可能误触发，真图联调时按实际表现调整。
- **未覆盖 3**：`map_load_timeout`（12s）路径只有代码分支，未实测——假 AMap 注入下 `window.AMap` 已存在，加载器直接返回，走不到网络超时。

## 8. 证据清单

| 文件 | 内容 |
| --- | --- |
| `evidence/d9-before-fix-p2d3.txt` | 修复前三次点击全开错钉的原始输出（含三档圆心间距、邻钉列表） |
| `evidence/d9-regression-report-p2d3.json` | 修复后 9 次点击的命中日志（点击点、最近圆心距离排序、期望/实际）＋三档几何与落钉校验 |
| `evidence/d9-{320,390,1280}-01-overlap.png` / `-02-click-poicenter.png` / `-02-click-label.png` | 重叠现场、点 POI 圆心后抽屉、点标签后抽屉 |
| `evidence/responsive-report-p2d3.json` + `responsive-{320,390,1280}-0N-*.png` | 三档布局与交互回归（与 P2-D2 同口径） |
| `evidence/amap-degrade-report-p2d3.txt` + `amap-degrade-*-p2d3.png` / `amap-key-required-p2d3.png` | 瓦片失败、渲染超时、无 Key 三条降级路径 |
| `evidence/unit-tests-p2d3.txt` | 58/58 单测原始输出 |
