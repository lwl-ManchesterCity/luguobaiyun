# 管理面本地实测记录（P2-D3 阶段 A）

> 运行环境：`node dev/local.mjs 8787`（内存夹具，重启即归零），夹具口令 `dev-fixture-token-not-real`（显式非真实）。
> 全部操作只在本机，不碰云端。浏览器：headless Chromium（Playwright），390×844 / 320×568 / 1280×800。
> 原始数值：`evidence/admin-report-p2d3.json`；HTTP 层原始输出：`evidence/admin-api-raw-p2d3.txt`；单测：`evidence/unit-tests-p2d3.txt`。
> 未配置 ADMIN_TOKEN 的 503 路径用临时无口令服务（8788）；种子幂等用空库服务（8789），两者均不入仓。

## A1 入口可见性

| 场景 | 结果 |
| --- | --- |
| `/`（不带参数） | `#admin-btn` hidden、display none；DOM 里无任何 `?admin=1` 的内联链接或文案 |
| `/?admin=1` | 按钮可见，文本「管理」；顶栏 67px、单行（按钮 y 坐标唯一） |
| 输入正确口令后 | 按钮文本「管理中」，`sessionStorage.luguo-admin` 写入 |
| 刷新页面 | 顶栏保留「管理中」，启动时静默校验一次口令 |

## A2 删除链路（任意卡）

删除对象：`a_moxingling` 上新发的游客卡（该锚点原有 3 张种子卡）。

| 时点 | 锚点数 | 全山最新（总/示例/游客） | 标记数 | heat-2 标记 | 抽屉卡数 | 抽屉 meta |
| --- | --- | --- | --- | --- | --- | --- |
| 删除前 | 15 | 20 / 18 / 2 | 15 | 1 | 4 | 命名景点 · 4 条记忆 |
| 删除后 | 15 | 19 / 18 / 1 | 15 | 0 | 3 | 命名景点 · 3 条记忆 |

- 光晕同步回落：`marker poi heat-2` → `marker poi heat-1`（阈值 4 张）。
- 接口复核：`GET /cards?anchorId=a_moxingling` 不再返回该卡；`GET /cards?feed=latest` 不含该 id；`/anchors` 该锚点 `cardCount` 3。
- 软删除语义（单测覆盖）：`cards.status = 'deleted'`，行保留；`GET /cards` 与 `/image/<id>` 均不再返回；图片对象从 storage 移除。
- 重复删除同一张：仍 200 `{ok:true}`，不再二次减计数（幂等）。
- 最新流面板同步：删除后 `#feed-list` 内已无该条文案（截图 `admin-390-05-feed-after-delete.png`）。

## A3 一键重置

重置前：14 个锚点 + 1 个游客自由钉（共 15），20 张卡（18 示例 + 2 游客），2 个自由钉。

| 指标 | 重置前 | 重置后 |
| --- | --- | --- |
| 锚点 | 15（12 POI + 3 自由钉） | 14（12 POI + 2 种子自由钉） |
| 全山最新 | 20（18 示例 + 2 游客） | 18（全示例，游客 0） |
| 标记 / heat-2 | 15 / 0 | 14 / 0 |
| 回执 toast | — | 「已重置：2 条卡、1 个自由钉」 |

- POI 与种子逐锚点比对：14 个锚点 `cardCount` 与 `data/seed-cards.json` 完全一致，`drift = []`。
- 种子自由钉保留：`a_free_jumao`（2 张）、`a_free_tingzi`（1 张）在重置后仍在地图上；游客新建的「临时自由钉」被清掉。
- 重复重置幂等：第二次返回 `{deletedCards: 0, deletedFreeAnchors: 0}`。
- 重置后无孤儿卡：`/cards` 全部 18 条的 `anchorId` 都能在 `/anchors` 找到；点最新流里「山径橘猫」的卡能正常打开线程（标题「山径橘猫」、2 条记忆）。

## A4 fail closed 三态

| 场景 | HTTP | Body |
| --- | --- | --- |
| 缺 `x-admin-token` | 403 | `{"error":"forbidden"}` |
| 错 `x-admin-token` | 403 | `{"error":"forbidden"}` |
| 授权后删不存在的卡 | 404 | `{"error":"not_found"}` |
| 未配置 `ADMIN_TOKEN`（check/delete/reset/seed 四端点） | 503 | `{"error":"service_not_configured"}` |

- 响应体只含 `error` 键，不含变量值、堆栈、文件路径（正则扫描 `ADMIN_TOKEN|dev-fixture|stack|at *.mjs` 均为 0 命中）。
- 错口令无副作用：卡仍在公开列表、锚点计数不变（单测 `错口令删除：403 且无副作用`）。
- UI 层：错口令 → toast「管理口令不对」、按钮回落「管理」、`sessionStorage` 不落值，再点可重新输入（prompt 出现 2 次）。
- 页面启动时 `sessionStorage` 里是陈旧口令 → 自检失败即清除，按钮回落「管理」，卡片上没有删除按钮。
- 未配置口令的部署（8788）：toast「管理服务尚未配置」，按钮「管理」，不落 storage。

## A5 种子注入幂等（本地夹具）

空库服务（8789）连续两次 `API_BASE=… ADMIN_TOKEN=… node scripts/seed.mjs --allow-stub`：

```
-- 第一次 -- 200 {"ok":true,"anchorsInserted":14,"cardsInserted":18}
-- 第二次 -- 200 {"ok":true,"anchorsInserted":0,"cardsInserted":0}
-- 注入后 -- anchors 14（poi 12 / free 2），cardCount 合计 18；feed 18（isSample 18）
```

`data/pois.json` 与 `data/seed-cards.json` 同源，第二次全 0、计数不翻倍。

## 截图

| 文件 | 内容 |
| --- | --- |
| `admin-390-01-no-param.png` | 不带参数：无管理按钮 |
| `admin-390-02-param-entry.png` | `?admin=1`：入口出现 |
| `admin-390-03-delete-buttons.png` | 管理态线程：每张卡带「删除」 |
| `admin-390-04-after-delete.png` | 删除后：抽屉少一张、meta 回落 |
| `admin-390-05-feed-after-delete.png` | 最新流同步移除 |
| `admin-390-06-before-reset.png` / `admin-390-07-after-reset.png` | 重置前后 |
| `admin-390-08-seed-free-pin.png` | 重置后种子自由钉仍可打开 |
| `admin-390-09-wrong-token.png` | 错口令：toast + 按钮回落 |
| `admin-390-10-stale-token.png` | 陈旧口令被清除 |
| `admin-390-11-unconfigured.png` | 未配置口令的提示 |
| `admin-320-11-admin-topbar.png` / `admin-1280-11-admin-topbar.png` | 320/1280 管理态顶栏 |
| `admin-390-beforefix-topbar.png` / `admin-390-beforefix-orphan.png` | 修复前：顶栏按钮折行、重置后种子卡成孤儿 |

## 修复前对照（本轮挖出的缺陷，均已修）

| 编号 | 修复前实测 | 修复后实测 |
| --- | --- | --- |
| F1 口令未校验即宣告开启 | 输入任意字符串 → toast「管理模式已开启」，按钮「管理中」 | 走 `POST /admin/check`；错口令 → 「管理口令不对」、不落 storage |
| F2 错口令后卡死 | storage 保留错值，再点管理按钮直接弹「一键重置」，无法重输 | 403/503 自动清除口令并回落「管理」，再点重新 prompt |
| F3 重置回执膨胀 | 「已重置：3 条卡」但实际只有 2 条活的；第二次重置仍报 3 | 只统计 `status='active'` 的游客卡；第二次重置 `{0,0}` |
| F4 重置删掉种子自由钉 | 3 张示例卡挂在已删锚点上，点开提示「这个地点不在了」，抽屉不开 | 带种子的自由钉保留，孤儿数 0，点开正常 |
| F5 顶栏被管理入口挤成两行 | 390/320 顶栏 78/73px，四个控件按钮文字各折两行，「本地演示」压到标题 | 顶栏 67/62px（与无管理入口一致），单行、无溢出 |
