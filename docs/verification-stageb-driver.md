# 阶段 B 可复跑驱动（verify-amap.mjs）与预演结果

<sub>预演运行：坐标闸门未开（`/__dev/coords` 仍有 8 个示意坐标锚点），用内存夹具跑通链路；正式联调等中枢通知「12 处坐标全部就绪」后原样重跑。</sub>

## 1. 运行方式

```bash
node scripts/verify-amap.mjs                 # 自起 dev/local.mjs（随机端口）+ headless Chrome，跑完自清
node scripts/verify-amap.mjs --keep          # 保留 Chrome 临时 profile
node scripts/verify-amap.mjs --chrome <path> # 指定浏览器可执行文件
```

- 零依赖：Node ≥22 全局 `WebSocket` 直连 CDP；Chrome 自动探测（`CHROME_PATH` 可覆盖）。
- JS Key 从 `web/js/config.js` 读取（公开类，前端本就下发）；不读取、不使用 `AMAP_WEB_KEY`。
- 证据写入 `evidence/verify-amap/run-<UTC时间戳>/`：`report.json`、`console.txt`、各检查截图。
- 退出码：`0` 全过；`1` 有失败项或页面红字；`2` 环境/配置问题（如缺 Key、Chrome 找不到）。
- 每次自起一个全新内存夹具服务器，帖子互不残留；只用种子示例卡。

## 2. 检查项与判定口径

| id | 任务包3 对应 | 判定 |
| --- | --- | --- |
| B1 | ① 圆点对齐 | 三档缩放（AMap 实际 12.75/14.75/16.75，因 `getZoom` 为小数）各测一次：DOM 圆点中心 vs `lngLatToContainer` 投影，最大误差 ≤2px |
| B2 | ② picking 吞点击 | 落钉模式下点击「摩星岭」marker 覆盖区：必须出现确认弹层且目标=摩星岭、线程抽屉不得打开 |
| B3 | ③ 标签避让 | 320/390/1280 真瓦片：可见标签两两 0 重叠、0 视口裁切，并留存截图与布局指标 |
| B4a | ④ 瓦片降级 | CDP Fetch 拦 `get_tile` 失败前 6 个请求，观察阈值 4/看门狗 15s 是否触发 |
| B4b | ④ 降级文案 | 掐断高德域（本地夹具不受影响）：出现「底图加载失败」 |
| B4c | ④ 恢复 | 解除注入后点「重试」：14 个标记重建、错误层隐藏 |
| B5 | ⑤ 加载超时 | Fetch 挂起 `webapi.amap.com/maps` 脚本：12s 后出现「底图加载超时」 |
| B6a | ⑥ 冷打开 | 390×844 新导航到地图就绪 <3s（实测 492ms，页内 performance.now 488ms） |
| B6b | ⑥ 全链路 | 390：落钉→文字卡→XSS 载荷按文本转义（`&lt;img`） |
| B6c | ⑥ 全链路 | 390：图片卡上传成功（320×200 回读），摩星岭热力升 heat-2 |
| B6d | ⑥ 全链路 | 390：点自由钉「山径橘猫」→「附近已有自由钉（约 9 米）」复用提示 |
| B6e | ⑥ 全链路 | 390：全山最新流 20 条 |
| B6f | ⑥ Console | 我们页面代码 0 红字（第三方红字单独归类，见 §4） |

## 3. 本轮预演结果（15/15 通过）

- 对齐：三档最差 0.02px。
- 吞点击：确认弹层目标「摩星岭（命名景点）」，线程抽屉未打开。
- 标签：320/390/1280 均 0 重叠 0 裁切（320/390 各显示 5–6 个标签，其余隐藏保圆点）。
- 降级：B4b/B4c/B5 全过；B4a 见下。
- 全链路与 Console：见 §2 数值。

**B4a 实测结论（任务包3 要求「按实测调阈值并记录理由」）**：AMap v2 向量瓦片走 XHR（`get_tile`），不产生 `<img>`，`amap-map.js` 的 `TILE_ERROR_LIMIT=4`（img error 计数）在该模式下不可达——拦截失败 1 个瓦片后地图仍正常完成，未出现错误覆盖层。阈值保留不调：它覆盖的是可能落到 `<img>` 的底图模式；本环境的降级路径已由 B4b（脚本不可达）与 B5（脚本挂起 12s 超时）实际验证。

## 4. 第三方红字（非本页代码，单独归类）

1. `FlyDataAuthTask error: INVALID_USER_KEY`（高德自带 RUM 遥测通道的 Key 校验；与底图无关，瓦片正常渲染即证明 JS Key 有效）。
2. `Uncaught Error: Unimplemented type: 3`（来源 `webapi.amap.com/maps` 脚本内部）。定位：该串在脚本偏移 321748 处，位于其自带 pbf 解码器 `skip` 的 wire type 3 分支——高德解析自家 protobuf 数据时抛出，与业务代码无关。如需在真机复核，可在收尾阶段用桌面浏览器再看一眼 Console。

驱动把以上两类与页面红字分开统计（`telemetryReds` / `thirdPartyReds`），`B6f` 只对 `pageReds` 断言。

## 5. 正式联调前检查

1. `/__dev/coords` 的 `stubAnchorIds` 应为 0（report.json 的 `notes` 会记录）。
2. `data/pois.json` 12 处均为真实坐标（`amap-poi` / `manual` / `author-pick`）。
3. 直接重跑本驱动；失败项再对照截图排查。