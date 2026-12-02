# CHANGELOG

## 2026-11-27 · P2-D4b 真地形接入（MapLibre，模型：DeepSeek-V4.1-Flash）

- 作者反馈 P2-D4 的单张 `ImageLayer` 是「贴图」，放大必糊，也没有路网/水域/地名；改为 **MapLibre GL JS 4.7.1 + OpenFreeMap 矢量底图 + AWS Terrarium 30m DEM**，不再用一张大图铺满。
- `web/js/map/maplibre-map.js`：与 stub/amap 同一适配器契约；HTML 覆盖层复用 `hit-test` / `planLabels`；2D 常驻 hillshade，鸟瞰 `setTerrain` + 60° pitch（真高程，不再销毁重建整张图）。
- `web/js/datum.js`：GCJ-02 ↔ WGS-84 迭代互转。只在适配层转换；索引、发布、管理、POI 写回仍全部是 GCJ-02。新增 4 项单测（摩星岭约 620m 偏移、往返 <1cm、境外/非法输入）。
- 样式：OpenFreeMap dark 运行时改深绿 land/water、灰道路、低饱和黄色步道、浅色地名；hillshade 插在 land 与道路之间。底图/地形署名 `© OpenStreetMap · OpenFreeMap · 地形 AWS`。
- 依赖：`web/vendor/maplibre-gl.js` + CSS 本地化（4.7.1），不走 CDN；`config.mapProvider='maplibre'`，高德保留为 fallback（`mapProvider='amap'`，继续用 `terrain-baiyun.png`）。
- 修正 MapLibre 给容器加 `.maplibregl-map{position:relative}` 覆盖 `.map-container{position:absolute}`、导致容器高度塌成 0 的问题（用 `#map-container` ID 规则压住）。
- 地图只做白云山：视域取 12 个 POI 外接框 + 0.001°（约 100m）；地图铺满页面（去掉竖版地图卡），`fitBounds` padding 16 + `minZoom 13`；不再使用两侧绿色渐隐（作者要求），两侧保留底图上下文；落钉/管理点选仍限制在 +100m 内。
- 地形再优化（作者反馈「山体轮廓看不清」）：弃用运行时双 hillshade（225° 侧光叠 315° 主光会发灰、发糊）。新增 `scripts/build-relief-tiles.mjs`，从 SRTM 1″ 烘焙 **z13–16 浮雕瓦片** `web/data/relief/{z}/{x}/{y}.png`（156 张 / 3.2MB）：高程染色（低处深绿 → 高处灰绿）+ 315° 光影 + 边界羽化；以半透明栅格压在 land/water 之上、道路与地名之下，`raster-dem` 仅保留给鸟瞰 `setTerrain`。新增 `tests/relief.test.mjs`（覆盖范围 + PNG 256×256）。
- 色调提亮：land/water/hillshade 整体提亮（land #1f4a34、hillshade highlight 0.55），移除黑色暗角，西门/西北角不再有黑块。
- 按作者要求移除地图上的 POI 圆点（只留地名胶囊）、主脊蓝线、最新评论卡片；MapLibre `setPreviews` 变为空操作。`planLabels` 对 null 标签加 guard，修复 320px 下标签避让抛异常/重叠。
- 山体细节：试过 SRTM 20m 等高线（白线），作者反馈太乱，已移除；地形细节保留 hillshade + 提亮后的 land/water。
- 登山线路：`scripts/fetch-routes.mjs` 用 OSRM 步行路由（OpenStreetMap，ODbL）生成 `web/data/routes.json`——南门（经山顶广场）→ 摩星岭 3.2km、西门（经黄婆洞/明珠楼）→ 摩星岭 5.9km；MapLibre 用橙色/蓝色实线 + 起点/线路标签绘制。
- 沿途景点：`scripts/build-landmarks.mjs` 按官方途经点沿线路生成 19 个 WGS 点位 `web/data/landmarks.json`；MapLibre symbol 11px + 深色 halo、自动碰撞避让。POI 地名改为无底板 11px 文本 + 阴影，去掉原来的大号深色胶囊，避免遮挡路线。
- 可点性修复（作者反馈「很多地点点不了」）：标签布局从「只放下方、放不下就隐藏」改成 `placeLabels()` 四候选位（下/上/右/左），14 个锚点标签从 5 个可见提升到 14 个；仍放不下的点保留 5px 小圆点兜底，不再是透明热区（`.marker.is-unlabeled::before`）。
- 景点可点：`maplibre-map` 新增 `onPlace`，点沿途景点或底图地名时按 `queryRenderedFeatures` 取标签坐标——同名锚点直接开线程；没有线程的景点直接进发布面板「发布到：桃花涧」；道路/水系/线路标签不参与。
- 只发在官方景点：按作者要求去掉「新自由钉 / 给这个角落起个名」和「钉一个新的」复用单选。手点空白处时用 `nearestPlace()` 吸附最近景点（POI 用原有 120m 半径，沿途景点 250m）；吸附不到就提示「这里不是已收录的景点」并留在选点模式，不再创建任意命名地点。确认框只保留「将发布到：XX（景点）」；`#pin-name` / `#confirm-reuse` 从 DOM 与样式移除。
- 修复北线景点点不动：茶趣园、明珠湖等在初始视域 +100m 之外，点击被 `inView` 拦掉；点击/落点改按整座白云山 `BAIYUN_BOUNDS`（`inMountain`）判定。新增 `tests/landmarks-bounds.test.mjs`：19 个沿途景点必须全部可点。
- 修复评论抽屉打开时仍有「看不见的按钮」：被抽屉盖住的顶栏与地图控件原先还能 Tab 聚焦/回车触发，现设为 `inert`。
- 官方景点直发（作者：自由钉删掉，以官方为主）：新增 `data/spots.json`——19 个沿途景点（`kind=spot`，GCJ），dev 夹具与 `scripts/seed.mjs` 都会注入；在景点发帖不再新建自由钉，而是直接挂在该官方点位上（无内容时点景点直接进发布面板，有内容则开线程）。spot 不生成 DOM 圆点/标签，视觉仍由 MapLibre 景点标注承担；`resolveTarget` 把 spot 与 POI 一样作为官方点吸附。此前发帖产生的自由钉已从本地夹具移除。
- 去掉顶栏「写留言」按钮：点地图上的景点已经能直接写，按钮只会先进入选点模式、多一步。选点模式仅保留给管理端的「去点选」；`verify-amap` 的 B2 改用测试钩子进入选点，B6b 改为直接点景点标签（15/15）。
- 文案说人话：顶栏「全山最新」→「最新留言」、「留一条」→「写留言」，同步改一律的面板标题、发布面板、空状态、选点提示、按钮和 toast。
- 评论列现在可以收起：桌面默认展开，点右上 ✕ 后地图铺满整页，顶栏「全山最新」可重新打开；窄屏仍是抽屉。移除了 `≥1280` 时强制 `display:flex` 和隐藏 `✕ / 全山最新` 的规则（这正是之前「想隐藏却不行 / 有个隐藏按钮」的原因）。`verify-amap` 新增 B10（1280 收起 → 地图变宽 → 再打开）。
- 删除虚构地点（作者要求「没有这地点就删了」）：`data/seed-cards.json` 移除演示自由钉「山径橘猫」「半山亭子」及 3 张示例卡，`freeAnchors` 留空；地图只剩 12 个真实 POI，不再出现「· 示意坐标」。`verify-amap` 的 B6d 改为复用 B6b 现场创建的自由钉，标记下限降到 12。
- 验证：单测 119/119（多候选位 4 项、景点吸附 2 项、景点可点范围 3 项）；`verify-amap.mjs` 新增 B9（点「桃花涧」应直接进发布面板，不再出现起名弹窗），MapLibre 16/16。
- 代理：系统 bypass 增加 `*.openfreemap.org`、`*.amazonaws.com`；`*.amap.com`、`*.autonavi.com` 保留。
- 验证：单测 114/114；`verify-amap.mjs` 改为按 provider 分支，MapLibre 16/16（B1、B7a/B7b、B8、B9、B10、B2、B3×3、B6a–f；B4/B5 是 AMap 专属故障注入，MapLibre 跳过）；B1 跳过隐藏 marker。证据 `evidence/verify-amap/run-20261201T093937/`（含 2D/3D 地形、390/320 标签）。
- 注意：生产需保证 `tiles.openfreemap.org` / `s3.amazonaws.com` 可达，并保留 OSM/OpenFreeMap/AWS 署名；若不可达，可切回 `mapProvider='amap'`。
- 红线遵守：`data/pois.json` 未 stage、未改坐标；Key/securityJsCode 未进日志/截图/commit；未 push。

## 2026-11-27 · P2-D4 地形图稳定化（贴图方案，已被 P2-D4b 取代，模型：DeepSeek-V4.1-Flash）

- 依次排查：config 三字段与 `mapProvider='amap'` 均已就绪；真正第一层原因是**系统代理掐断 `jsapi.amap.com` / `restapi.amap.com`**（浏览器 `ERR_CONNECTION_CLOSED`，地图 init 等不到首屏 `complete`，14 个 marker / 信息流 / 地形层都不出现，15s 后报渲染超时）。已在本机系统代理 bypass 列表加入 `*.amap.com`、`*.autonavi.com`，并在降级文案里直接提示。
- 第二层原因是图像与叠层：旧烘焙图上半幅有「远山雾」横向渐变（行均值 128→44），`styles.css` 的 `.map-atmos` 又铺了一层浅色雾，叠在 dark 底图上就是「大片浅色横条 + 发白」。删除烘焙雾化、压低太阳高度角（45°→32°）、拉大明暗比（k 0.38+1.02·shade → 0.14+1.72·shade）；大气层改为纯暗角，鸟瞰时只用深色渐变压住 3D 亮蓝天空。图片外圈 90px 渐隐，鸟瞰不再露出矩形硬边。
- 高位缩放：单张 1600px 图在 16 级以上是硬拉伸（30m DEM 本身也只有 288×274 格），15.5 级后线性淡出、17 级交给 dark 底图，避免「越放越糊」。
- 鸟瞰：仍为 60°、2D/3D 整图重建；进入时最低 15 级（否则整座山缩成中间一小块），退出恢复进入前缩放与当前中心。实测 `skyColor` / `AMap.SkyLayer` 在当前 2.0 构建不改变画布天空，改用 CSS 深色渐变。
- 单测 102/102 绿（新增地形淡出边界）；`verify-amap.mjs` 新增 B7a/B7b（地形层可见、图片 ≥1MB、鸟瞰 60° 仍可见），17/17 通过；证据 `evidence/verify-amap/run-20261127T073338/`（含 `terrain-2d-1280.png`、`terrain-birdseye-1280.png`）。落钉/发卡 B1–B6 全绿未回归。
- 红线遵守：`data/pois.json` 未 stage、未改坐标；Key/securityJsCode 未进日志/截图/commit；未 push。

## 2026-11-23 · P2-D3 阶段 A（管理面本地实测，模型：WorkBuddy / DeepSeek-V4.1-Flash）

- 六项要求逐项实测通过：入口不公开链接化（`?admin=1` 才出现按钮）、删除三路同步（抽屉/最新流/卡数光晕）、重置保留 POI 与种子、错/缺口令 fail closed、种子注入幂等（`14/18` → `0/0`）、证据与单测。
- **修复 F4（P1）：重置把带示例种子的自由钉一起删掉**，3 张示例卡挂到已删锚点上——最新流里还在，点开提示「这个地点不在了」。新增纯函数 `functions/admin.mjs` 的 `resetPlan()`：带活跃示例卡的自由钉保留，其余丢弃；`cardCount` 改为对所有存活锚点按活跃示例卡重算（原来只重算 POI）。
- 修复 F3（P2）：重置回执统计把历史软删卡也算进去（实测报 3 条实际只有 2 条，且第二次重置仍报 3）。查询与更新补 `status='active'`。
- 修复 F1（P2）：口令未经校验就宣告「管理模式已开启」。新增 `POST /admin/check`（常量时间比较，成功只返回 `{ok:true}`），前端先校验再落地状态与 `sessionStorage`。
- 修复 F2（P2）：错口令留在 `sessionStorage` 后管理入口卡死——再点按钮直接弹「一键重置」，无法重输。现在 `forbidden` / `service_not_configured` 一律清口令并回落「管理」；启动时对已有 token 静默自检一次。
- 修复 F5（P1，布局）：管理入口把顶栏挤成两行（390/320 顶栏 67/62 → 78/73px，按钮文字各折两行、徽标贴标题）。`.btn` 加 `white-space: nowrap`、管理态隐藏本地徽标、≤360px 收紧间距字号，管理态顶栏回到 67/62/81px，与无管理入口一致。
- `createMemoryRuntime({ adminToken })` 支持注入 `null`，以便复现「未配置」503 路径；新增 9 项管理面单测（58 → 67 全绿）。
- 文档与证据：`docs/verification-p2d3-admin.md`（逐项实测、5 个缺陷、偏离、未覆盖、阶段 B 闸门）；`evidence/admin-local-p2d3.md`、`admin-report-p2d3.json`、`admin-api-raw-p2d3.txt`、13 张截图（含 2 张修复前对照）、`unit-tests-p2d3-admin.txt`。
- 阶段 B（真 Key 联调）闸门未满足：`config.js` 三字段仍空、`mapProvider='stub'`、`pois.json` 12/12 `coordinateSource='pending'`。未自填任何 Key，未做云端操作。

## 2026-11-23 · P2-D3（中枢验收 D9 返工 + amap 适配器，模型：WorkBuddy / DeepSeek-V4.1-Flash）

- **修复 D9（P1）：低缩放热区重叠时邻钉偷点击**。根因是 `pointerup` 用 `elementFromPoint` 取 DOM 最上层元素——D7 把可点区扩到 40px 后，邻钉圆点的热区盖住了目标圆点（390 实测两钉圆心相距 15px）。改为「最近圆心优先」：候选 = 圆心距点击点 ≤ 20px 的 marker，取距离最小者，同距时 POI 优先。
- 命中判定抽成纯函数模块 `web/js/map/hit-test.js`（`nearestCenter` / `resolvePointer` / `planLabels`，无 DOM 依赖），stub 与 amap 共用；落钉模式仍走坐标分支，不受影响。
- 附带修复：标签矩形纳入命中。改最近圆心后标签下半部（距圆心 20–32px）点不动了，实测复现后把「点在标签文字上」算作点该钉——标签避让时已让开别人看得见的圆点，不会错抢。
- 标签避让的「他人圆点」占位改用可见圆点半径 10px，不用触控半径 20px：同半径下 320px 只剩 4/15 标签（实测扫 8/10/12/14/20px → 8/8/7/7/4），地图会被读成一片点。两档半径的关系与理由写进模块注释与单测。三档标签显示量与修复前一致（8/11/12 of 14），零重叠、零裁切。
- **amap 适配器完整实现**（与 stub 同契约，单测断言方法集一致）：JS API v2 加载（超时 12s、`securityJsCode` 注入 `_AMapSecurityConfig`）、GCJ-02 零转换、`anchor:'top-center'` + `translateY(calc(var(--dot)/-2))` 圆点对齐、标签避让迁到屏幕坐标（`lngLatToContainer` + 共用 `planLabels`，zoomend/moveend/ResizeObserver 触发）、缩放夹取与 stub 同档 12–19、`fitBounds` 按 POI 集合包围盒。
- **瓦片级失败降级**：容器内 `<img>` 报错计数（阈值 4）+ 首屏 `complete` 看门狗（15s）→ `map-error` 遮罩（区分「瓦片加载失败 / 渲染超时 / 加载超时 / 未配置 Key」）+ 重试按钮重建适配器与标记。`init` 等首屏 `complete` 才 resolve，避免重试期间先白屏 15 秒。
- 新增 18 项单测（58/58 绿）：重叠命中、热区边界、落钉模式不受影响、同距 POI 优先、标签命中、标签避让半径、缩放夹取、POI 包围盒、适配器契约、无 Key 失败、脚本地址与 securityJsCode。
- config 增加 `amapSecurityJsCode`，三字段值留空、默认仍 `stub`（作者自填并切 `amap`）。未做真 Key 联调、未取 POI 坐标、未做种子注入。
- 文档与证据：`docs/verification-p2d3.md`；`evidence/d9-before-fix-p2d3.txt`（修复前三次点击全开错钉）、`d9-regression-report-p2d3.json` + 9 张截图、`responsive-report-p2d3.json` + 20 张截图、`amap-degrade-report-p2d3.txt` + 3 张截图、`unit-tests-p2d3.txt`。

## 2026-11-23 · P2-D2 预备（本地开发移交 workbuddy，模型：WorkBuddy / DeepSeek-V4.1-Flash）

- 环境自检：40/40 单测复跑通过；`node dev/local.mjs 8787` 内存夹具起服，stub 发布链路走通。前端改动，服务端零变更。
- 三档分辨率实测（Chromium，Playwright 脚本在仓库外运行）：320×568 / 390×844 / 1280×800 全部无横向溢出、无元素溢出视口、0 控制台错误；390 抽屉全屏 + sheet 底部弹出、320 不崩、1280 侧栏流常驻。
- **修复 P0 缺陷一：真实浏览器点击锚点打不开线程**。地图容器 `pointerdown` 立即 `setPointerCapture`，`click` 被重定向到容器，marker 上的监听永不触发（P2-D1 用脚本直接派发 click，漏测）。改为 `pointerup` 坐标命中测试分发；落钉模式仍按坐标落点。
- **修复 P0 缺陷二：圆点视觉位置与坐标点相差一个标签高度**，点「摩星岭」被判定成「新自由钉」（zoom 13 偏差约 420m）。改为 `--dot` 变量 + `translate(-50%, calc(var(--dot)/-2))`，圆点圆心对齐坐标；amap 适配器同步 `anchor:'top-center'`（待 Key 联调复核）。
- 修复 P1：标签互相压字（390 四组 / 320 六组 / 1280 一组）→ 贪心避让，按「卡数多、POI 优先」占位，冲突只隐藏标签保留圆点，缩放后自动重算；贴边锚点内缩、完全出视口则隐藏（不再钳到边缘制造假位置）。复测三档 0 组重叠、0 裁切，放大两级后 14/14 标签全显。
- 修复 P2：落钉提示/toast 因 `left:50%` 可用宽度减半被挤成多行；390 顶栏换行占 113px → 单行 67px（地图 +46px）；圆点命中区扩至约 40px；深色主题焦点描边与原生文件按钮适配。
- 移除 stub 底图内置的「黄婆洞水库/摩星岭」装饰文字（与真实锚点重名且位置不一致）。
- 文档与证据：`docs/verification-p2d2.md`（三档数值、8 项缺陷、Key 到位后清单、遗留问题）；`evidence/responsive-report-p2d2.json` + 20 张截图 + `unit-tests-p2d2.txt`。未做任何云端操作，未提交 git。

## 2026-11-23 · P2-D1 交付

- Sites 初始化：站点「路过 · 白云山」（luguobaiyun-2mkjbrbikee.qoder.zone，private）；database/functions/storage 开通（function_backend）；schema.sql 迁移应用并核验（anchors/cards + 3 索引）；完整草稿（web + functions + read_write + secretNames ADMIN_TOKEN）就绪。**未公开发布**；私有发布待作者填写 ADMIN_TOKEN 后继续（草稿 action 已保留）。
- 服务端护栏：文本 ≤500 码点 + 关键词过滤；图片 jpg/png/webp ≤5MB 魔数/尺寸校验；ipHash 限频小时 5/日 20；EXIF 双剥离（客户端 canvas 重编码 + 服务端字节级剥离）。40 项单测全绿，含「GPS EXIF 测试图 → 存储对象无 EXIF」断言。
- 管理接口：/admin/delete、/admin/reset（保留 POI 与种子）、/admin/seed（幂等注入通道）；Admin Token 常量时间比较，值仅存站点 Secret。
- 前端脚手架：stub 地图适配层（AMap 适配器骨架待 Key）；落钉→吸附确认→sheet→发布全链路浏览器实测通过；光晕热度、全山最新流、线程抽屉、XSS 转义、图片卡链路。修复 `hidden` 被 CSS display 覆盖的缺陷。
- 种子骨架：scripts/poi-search.mjs（AMap Web 服务契约 + 无 Key stub）、scripts/seed.mjs；data/pois.json（附录 A 12 处，示意坐标显式标注）、data/seed-cards.json（18 张示例卡，含山径橘猫自由钉）。
- 文档与证据：docs/verification-p2d1.md（Sites 实测结论、Key 依赖清单、偏离说明）；evidence/（单测输出、浏览器实测、云端操作记录）。