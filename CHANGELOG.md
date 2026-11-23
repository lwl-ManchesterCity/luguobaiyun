# CHANGELOG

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