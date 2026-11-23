# P2-D2 浏览器实测记录（stub 地图 + 本地内存夹具）

- 日期：2026-11-23
- 环境：`node dev/local.mjs 8787`（内存夹具，重启归零）；Chromium（Playwright 1.63，脚本放在仓库外运行），视口 320×568 / 390×844 / 1280×800，移动档开启 `isMobile + hasTouch`。
- 页面：http://127.0.0.1:8787/
- 数值详见 `responsive-report-p2d2.json`，结论文档 `../docs/verification-p2d2.md`。

## 通过项（修复后复测）

| 检查 | 结果 |
| --- | --- |
| 点锚点圆点开线程 | 通过（三档视口；含标签被避让隐藏、只剩圆点的锚点） |
| 点圆点吸附 | 通过：390 点摩星岭圆点 →「摩星岭（命名景点）」（修复前误判「新自由钉」） |
| 文字卡发布 | 通过：201 → toast「已留在山上」→ 线程首位、锚点 heat-1→heat-2、最新流置顶 |
| 图片卡发布 | 通过：canvas PNG → 客户端重编码预览 → 提交 → `/functions/v1/app/image/:id` 加载成功 |
| 自由钉新建 | 通过：空白处落钉 →「新自由钉」→ 命名「实测角落」→ 新锚点入图入流 |
| ≤10m 自由钉复用 | 通过：点山径橘猫圆点 →「附近已有自由钉『山径橘猫』（约 0 米）」，默认复用；切「钉一个新的」出现命名行（`responsive-390-09-reuse-hint.png`） |
| XSS 转义 | 通过：`<img src=x onerror=alert(1)>转义 & "引号"` → 纯文本渲染，无 img 子节点 |
| 关闭路径 | 通过：Escape 关抽屉 / 退出落钉模式；确认弹窗「再想想」、sheet 关闭按钮 |
| 控制台 | 通过：三档视口全程 0 条 error / pageerror |
| 布局 | 通过：三档无横向溢出、无锚点被裁、标签 0 组重叠；320 抽屉/弹窗/sheet 均可完整操作 |

## 本轮修掉的两个 P0（含证据）

### 1. `setPointerCapture` 吞掉锚点点击

事件序列（`pointer-capture-event-log-p2d2.txt`，390px 点击圆点）：

```
pointerdown target=dot
mousedown   target=dot
pointerup   target=map-container   ← 容器在 pointerdown 时捕获指针
mouseup     target=map-container
click       target=map-container   ← 挂在 .marker 上的 click 永不触发
```

后果：真实浏览器里点锚点毫无反应；P2-D1 的实测用脚本直接派发 click 到元素上，因此漏过。
修复：`stub-map.js` 改为在容器 `pointerup` 里用 `elementFromPoint` 命中 `.marker` 再分发；落钉模式优先按坐标落点，标签压住的位置也能落钉。

### 2. 圆点视觉位置与坐标点相差一个标签高度

`.marker` 原为 `translate(-50%, -100%)`，坐标点落在**标签底边**，圆点圆心比真实坐标高约 36px（zoom 13 ≈ 420m），点圆点必然摔出吸附半径。
修复：`--dot` 变量 + `translate(-50%, calc(var(--dot)/-2))`，配合 `place()` 以圆点半高做视口钳制；`amap-map.js` 同步 `anchor:'top-center'`（真 Key 联调时复核）。

## 环境与限制说明

- 只做本地：未发布、未迁移、未读写任何 Secret；站点保持 private。
- 未上真机（iOS Safari / 微信 WebView / 软键盘遮挡）与 1920 宽未测。
- Playwright 的 `locator.click()` 对带 CSS transform 的绝对定位标记会偏移点击坐标（实测落在圆点上方 24px），故所有标记点击改用「取元素 box 后 `mouse.click` 中心点」的方式，与真实手指按点一致。
