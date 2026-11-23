# P2-D2 预备验证报告 —— 三档分辨率与点击链路实测

日期：2026-11-23。范围：P2-D2 预备（环境自检、stub 模式三档分辨率实测、布局缺陷修复）。未做任何云端操作。
唯一事实来源：`../路过白云山-开发计划.md`（v1.4）。

## 1. 环境自检

| 项 | 结果 |
| --- | --- |
| 单测复跑 | `node --test tests/*.test.mjs` → **40/40 通过**（Node v22.22.2，完整输出 `evidence/unit-tests-p2d2.txt`）；本次只改前端，服务端代码未动 |
| 本地预览 | `node dev/local.mjs 8787` 启动正常（内存夹具，重启归零）；`/`、`/functions/v1/app/anchors`（14 锚点）、`/cards?feed=latest`（18 张示例卡）均 200 |
| stub 发布链路 | 390px 下走通：留一条 → 点圆点 → 吸附确认 → sheet → 文字卡 / 图片卡 → 入线程 + 光晕升级 + 最新流置顶（明细见 §2.4） |
| 控制台 | 三档视口全程 **0 条 console error / pageerror** |

## 2. 实测结果

工具：本机 Chromium（Playwright 1.63，独立 Node 脚本，仓库外运行）。证据：`evidence/responsive-*.png`、`evidence/responsive-report-p2d2.json`。

### 2.1 布局指标

| 指标 | 320×568 | 390×844 | 1280×800 |
| --- | --- | --- | --- |
| 顶栏高度 | 61.8px | 66.6px | 80.7px |
| 地图区高度 | 506.2px | 777.4px | 719.3px（地图宽 960px） |
| 横向溢出 | 无（scrollWidth = 320） | 无（=390） | 无（=1280） |
| 线程抽屉 | 320×568 全屏 | 390×844 全屏 | 440px 右侧栏 |
| 发布 sheet | 从底部弹出，高 422.5，bottomGap 0，提交按钮可达 | 高 404.3，bottomGap 0 | 高 433.5，bottomGap 0 |
| 吸附确认弹窗 | 288 宽，完整落在视口内 | 358 宽，完整 | 420 宽，完整 |
| 全山最新 | 浮层 294.4 宽（右上角开关可开合） | 浮层 340 宽 | **常驻侧栏 320 宽，开关隐藏** |
| 标签显示/总数 | 8 / 14 | 11 / 14 | 12 / 14 |
| 标签重叠 | 0 组 | 0 组 | 0 组 |
| 锚点被裁切 | 0 | 0 | 0 |

标签数随缩放恢复：390/320/1280 放大两级后均为 **14/14 全部显示**（`labelsShown` 实测）。

### 2.2 关键结论对照计划 §5.4

- 390px：抽屉全屏 ✓、sheet 底部弹出 ✓、抽屉底部「在这里留一条」完整可见 ✓
- 320px：不崩 ✓（无横向溢出、无元素溢出视口、sheet 与确认弹窗均可完整操作）
- 1280px：侧栏流常驻 ✓（`position: static`，320px 宽，地图自动让位 960px）

### 2.3 发现并修复的缺陷（8 项）

| # | 严重度 | 缺陷 | 根因 | 修复 |
| --- | --- | --- | --- | --- |
| D1 | **P0** | 真实浏览器里**点击锚点打不开线程抽屉**（P2-D1 用脚本直接派发 click 才通过，属漏测） | 地图容器在 `pointerdown` 即 `setPointerCapture`，后续 `pointerup`/`click` 被重定向到容器，挂在 `.marker` 上的 click 永不触发；事件序列实测 `pointerdown target=dot → pointerup target=map-container → click target=map-container` | `stub-map.js`：移除 marker 自身 click，改为 `pointerup` 按坐标 `elementFromPoint` 命中 `.marker` 再分发（落钉模式仍按坐标落点，不被标签挡住） |
| D2 | **P0** | 圆点视觉位置 ≠ 坐标点：点「摩星岭」圆点，吸附判定给出「新自由钉」 | `.marker transform: translate(-50%,-100%)` 把坐标点放在**标签底边**，圆点中心比真实坐标高约 36px（zoom 13 约 420m），落点自然摔出吸附半径 | 引入 `--dot` 变量，改为 `translate(-50%, calc(var(--dot)/-2))`（圆点圆心对齐坐标）；`place()` 钳制基准同步改为圆点半高；`amap-map.js` 同步 `anchor:'top-center'` + `translateY(calc(var(--dot)/-2))`（**该处需 Key 到位后联调复核**） |
| D3 | P1 | 标签互相压字：390 共 4 组、320 共 6 组、1280 共 1 组（如「山顶广场×山径橘猫」「广州碑林×云萝植物园」） | 固定尺寸标签在低缩放下必然相撞，无避让策略 | `layoutLabels()` 贪心避让：按「卡数多 → POI 优先于自由钉」占位，与已放标签或**他人圆点**冲突则只隐藏标签、保留圆点；悬停可临时显示，缩放后自动重算（`labelsDirty`，仅锚点/缩放/尺寸变化时重算，平移不重算） |
| D4 | P1 | 贴边锚点被视口裁掉（390「白云山风景名胜区」左溢，320 再加「景泰坑」） | 锚点按坐标直接落位，边界点落在视口边缘 | `place()` 对贴边锚点做内缩钳制（不改变吸附计算），完全出视口的锚点隐藏而非钳到边缘（避免制造假位置） |
| D5 | P2 | 落钉提示条与 toast 文字被挤成 2–3 行（390 提示条仅 195×79） | 绝对定位 `left:50%` 使可用宽度减半，`max-width` 无从生效 | 加 `width: max-content` → 390 下 272×56、320 下 266×54.8，单行居中 |
| D6 | P2 | 顶栏在 390 换行成两行，占 113px（地图只剩 731px） | 品牌块 133px + 操作区 236px + 间距溢出约 11px | ≤480 收紧 padding/gap/chip，≤360 再降字号并隐藏「本地演示」角标（仅本机调试标识）→ 390 顶栏 113→66.6px，地图 +46px |
| D7 | P2 | 圆点触控目标仅 14px；标签被隐藏后仅 14×14，移动端难点 | 无扩展热区 | `.marker .dot::after` 加 13px 外扩透明区（≈40px 命中区） |
| D8 | P3 | stub 底图内置装饰文字「黄婆洞水库/摩星岭」与真实锚点重名且位置不一致；深色主题下焦点描边为浏览器默认蓝、原生文件按钮为浅色 | 视觉残留 / 未做主题适配 | 删除内置文字；补 `:focus-visible` 主题描边与 `::file-selector-button` 深色样式 |

### 2.4 390px 全链路复测（修复后）

| 检查 | 结果 |
| --- | --- |
| 点圆点吸附 | 「摩星岭（命名景点）」（D2 修复前为「新自由钉」） |
| 文字卡 | POST 201 → toast「已留在山上」→ 线程首位、卡片 3→4、锚点 `heat-1`→`heat-2`、最新流置顶 |
| 图片卡 | canvas 生成 PNG → 客户端重编码预览 → 提交 → `/functions/v1/app/image/:id` 加载成功（`naturalWidth > 0`） |
| 自由钉 | 空白处落钉 → 「新自由钉」+ 命名「实测角落」→ 新锚点出现在地图与最新流 |
| ≤10m 复用 | 点「山径橘猫」圆点 → 「附近已有自由钉『山径橘猫』（约 0 米）」，默认选中复用；切「钉一个新的」后命名行出现 |
| 文本转义 | 提交 `<img src=x onerror=alert(1)>转义 & "引号"` → 渲染为纯文本，无 img 子节点 |
| 关闭路径 | Escape 关抽屉 / 退出落钉模式均正常 |

## 3. 证据清单

| 文件 | 内容 |
| --- | --- |
| `evidence/responsive-report-p2d2.json` | 三档视口全部实测数值（布局、抽屉、sheet、弹窗、最新流、发布链路） |
| `evidence/browser-verification-p2d2.md` | 浏览器实测逐项结论 + 两个 P0 的事件级证据 |
| `evidence/pointer-capture-event-log-p2d2.txt` | D1 的原始事件序列日志（pointerdown/up/click 目标元素） |
| `evidence/responsive-{320,390,1280}-0N-*.png` | 首页 / 抽屉 / sheet / 落钉 / 确认 / 最新流 截图（2x DPR） |
| `evidence/responsive-390-07-after-text.png` / `-08-after-image.png` | 发布后状态（线程、光晕、图片卡） |
| `evidence/responsive-390-09-reuse-hint.png` | ≤10m 自由钉复用提示 |
| `evidence/unit-tests-p2d2.txt` | 40/40 单测原始输出 |

## 4. Key 到位后的本地工作清单（本次只列不做）

| # | 事项 | 依赖 | 备注 |
| --- | --- | --- | --- |
| 1 | `web/js/config.js` → `mapProvider:'amap'` + 填 `amapJsKey` | 高德 JS Key（作者注册并绑域名白名单） | 公开 Key；业务代码无需改动 |
| 2 | `AMAP_WEB_KEY=... node scripts/poi-search.mjs` 写回 `data/pois.json` | 高德 Web 服务 Key（只走环境变量，不落盘） | 核对 12 处 POI 落在白云山范围；取不到的由管理员点选补 |
| 3 | **amap 适配器联调**：验证 `anchor:'top-center'` + `translateY(calc(var(--dot)/-2))` 的圆点对齐（本次改动未经真 Key 验证） | JS Key | 与 D2 同源问题，必须在真地图上复核一次 |
| 4 | 决定 amap 下的标签避让 | JS Key | AMap Marker 无内置碰撞避让；可将 `layoutLabels()` 的占位逻辑复用到屏幕坐标（需在 `map.getSize()`/`lngLatToContainer` 基础上重写） |
| 5 | 真 Key 下复测三档分辨率 + 瓦片失败降级（`map-error` + 重试） | JS Key | 现 `map-error` 分支仅在 init 抛错时触发，瓦片级失败未覆盖 |
| 6 | 种子注入 `POST /admin/seed` | 云端（Admin Token） | **属云端步骤**，本地只做对照；不尝试发布 |
| 7 | 真机冒烟（iOS Safari / 微信内置浏览器） | 真机 | 重点看拖动平移与圆点点击的 pointer 兼容 |
| 8 | 管理员入口 `?admin=1` 与删除/重置 | 云端 Token | 本地可用夹具 token `dev-fixture-token-not-real` 验交互 |

## 5. 遗留问题与未覆盖

1. **amap 适配器全程未实测**（无 Key）：本次只做了与 stub 对齐的锚点修正，仍需真 Key 复核。
2. **未上真机**：仅 Chromium 三档视口（390/320/1280），iOS Safari、微信 WebView、软键盘弹起时的 sheet 遮挡均未验证。
3. 地图标记仍是 `div`，无键盘可达性（不能 Tab 聚焦、无 role/aria）；当前只支持指针操作。
4. ≤360px 隐藏「本地演示」角标（仅本机调试标识，不影响线上）。
5. `pointerdown` 立即 `setPointerCapture` 是 D1 的根源，现以 `pointerup` 命中测试规避；若后续引入拖拽库/手势，需复核该处的坐标分发。
6. 1920 宽未单独测（1280 已覆盖「侧栏常驻」断点逻辑）。

## 6. 边界自查

- 未做任何云端操作（无发布、无迁移、无 Secret 读写）；站点仍为 private。
- 未修改计划文档；未触碰 `thought-atlas/`、`~/.thought-atlas`、`~/.codex`。
- ADMIN_TOKEN / 高德 Key 的任何取值均未出现于仓库、日志或截图。
- 改动仅 3 个前端文件（`web/js/map/stub-map.js`、`web/js/map/amap-map.js`、`web/styles.css`）；未提交 git（等作者确认）。
