# P2-D3 阶段 A 验证报告：管理面本地实测

> 范围：计划 §4.3/§6 管理面，在 `dev/local.mjs` 内存夹具上实测（夹具口令 `dev-fixture-token-not-real`，显式非真实）。
> 约束遵守：只本地、不云端；未改计划文档；未接触任何真实 Key/ADMIN_TOKEN 值；本地 commit 不 push。
> 原始数据：`evidence/admin-report-p2d3.json`、`evidence/admin-api-raw-p2d3.txt`、`evidence/admin-local-p2d3.md`、`evidence/unit-tests-p2d3-admin.txt`。

## 1. 结论

六项要求全部实测通过（入口隐藏、删除三路同步、重置保留范围、fail closed 三态、种子幂等、证据与单测）。过程中挖出 **5 个缺陷**（1 个功能级 P1、3 个 P2、1 个布局 P1），全部在本地复现后修掉并回归。

单测 **58 → 67**（新增 9 项管理面）。改动 5 个文件 + 新增 2 个（`functions/admin.mjs`、`tests/admin.test.mjs`）。

阶段 B 闸门**未满足**，按任务包要求停在这里：`config.js` 三字段仍空、`mapProvider` 仍 `stub`、`data/pois.json` 全部 `coordinateSource: 'pending'`（12/12）。

## 2. 逐项实测

| 要求 | 结果 | 依据 |
| --- | --- | --- |
| 1. `?admin=1` 出现入口，不带参数不可见 | 通过 | 无参数：`hidden=true`、display none、DOM 无内联链接；带参数：可见、「管理」 |
| 2. 删除任意卡：线程 + 最新流同步、卡数/光晕回落、软删语义 | 通过 | 抽屉 4→3、meta 4→3 条、`heat-2`→`heat-1`、feed 20→19、`/cards?anchorId` 不再返回；行 `status='deleted'` 保留、图片对象删除、`/image/<id>` 404 |
| 3. 一键重置：清游客内容、留 POI 与种子 | 通过 | 锚点 15→14、feed 20→18（全示例）、14 个锚点计数与种子逐项一致（drift 空）、种子自由钉「山径橘猫 / 半山亭子」保留 |
| 4. 错/缺口令 fail closed | 通过 | 缺 header / 错口令 403 `{"error":"forbidden"}`；未配置 503 `{"error":"service_not_configured"}`；body 仅 error 键、无变量值/堆栈/路径 |
| 5. 种子注入幂等（本地对照） | 通过 | 空库两次 `seed.mjs`：`14/18` → `0/0`，锚点与卡数不变 |
| 6. 证据 + 可纯函数化补单测 + commit | 通过 | `functions/admin.mjs` 的 `resetPlan` 纯函数；`tests/admin.test.mjs` 9 项；见 §6 |

### 数值快照（390×844，夹具基线 14 锚点 / 18 卡）

| 时点 | 锚点 | 最新流（总/示例/游客） | 标记 | heat-2 |
| --- | --- | --- | --- | --- |
| 入口（无/带参数、登录后） | 14 | 18 / 18 / 0 | 14 | 0 |
| 删除前 | 15 | 20 / 18 / 2 | 15 | 1 |
| 删除后 | 15 | 19 / 18 / 1 | 15 | 0 |
| 重置前 | 15 | 20 / 18 / 2 | 15 | 0 |
| 重置后 | 14 | 18 / 18 / 0 | 14 | 0 |

## 3. 挖出并修掉的缺陷

### F4（P1）重置把带示例种子的自由钉一起删掉，种子卡变孤儿

- 现象：重置后 12 个 POI + 18 张示例卡都在，但「山径橘猫」「半山亭子」两个自由钉被标 `deleted`，挂在它们上面的 3 张示例卡成了孤儿——「全山最新」里还在，点开提示「这个地点不在了」，抽屉不打开（截图 `admin-390-beforefix-orphan.png`）。
- 根因：`/admin/reset` 无条件 `update anchors set status='deleted' where kind='free'`，而种子数据里自由钉是演示内容的一部分（计划 §7：2–3 个自由钉 + 示例卡）。
- 修法：新增纯函数 `resetPlan({ freeAnchors, sampleCards })`——**带活跃示例卡的自由钉保留，其余丢弃**；计数改为对所有存活锚点按活跃示例卡重算（原来只重算 POI）。
- 回归：重置后 `free` 锚点 2 个（2 张 / 1 张），孤儿数 0，点最新流里橘猫的卡正常打开「山径橘猫 · 2 条记忆」。

### F3（P2）重置回执数字随历史膨胀

- 现象：删除 1 张后重置，toast 报「3 条卡」而实际只有 2 条活的；连续第二次重置仍报 3。
- 根因：`victims` 查询没带 `status='active'`，把历史软删行一起统计；`update` 也没带状态条件。
- 修法：查询与更新都加 `status='active'`。回归：`2 条卡 / 1 个自由钉`，第二次重置 `{0,0}`。

### F1（P2）口令未经校验就宣告「管理模式已开启」

- 现象：prompt 里输入任意字符串（如 `wrong-token-abc`）即 toast「管理模式已开启」、按钮变「管理中」、`sessionStorage` 落值；首次真正删除才 403。
- 修法：新增 `POST /admin/check`（`requireAdmin`，成功只返回 `{ok:true}`），前端先校验再落地状态；失败提示「管理口令不对 / 管理服务尚未配置」，不写 storage。

### F2（P2）错口令后管理入口卡死

- 现象：错口令留在 `sessionStorage`，再点管理按钮直接弹「一键重置」（不再 prompt），管理员无法重新输入，只能手动清 storage。
- 修法：任何管理动作返回 `forbidden` / `service_not_configured` 时清 `sessionStorage`、按钮回落「管理」、下次点击重新 prompt；页面启动时对已有 token 静默自检一次，陈旧即清除。

### F5（P1，布局）管理入口把顶栏挤成两行

- 现象：加第 4 个控件后，390/320 顶栏从 67/62px 涨到 78/73px，「全山最新 / 留一条 / 管理」三个按钮文字各折两行，390 下「本地演示」徽标贴到标题（截图 `admin-390-beforefix-topbar.png`），地图少 11px。
- 修法：`.btn` 加 `white-space: nowrap`；管理态隐藏本地演示徽标（`body.is-admin #local-chip`）；≤360px 收窄 gap 与按钮字号（12px）。回归：管理态顶栏 67 / 62 / 81px，与无管理入口完全一致，无横向溢出；抽屉「在这里留一条」与 sheet 提交按钮在 320px 无溢出。

## 4. 改动清单

| 文件 | 改动 |
| --- | --- |
| `functions/routes.mjs` | 新增 `POST /admin/check`；`/admin/reset` 改用 `resetPlan`，只统计活跃游客卡，保留带种子的自由钉，计数按全部存活锚点重算 |
| `functions/admin.mjs`（新） | `resetPlan` 纯函数（保留/丢弃判定 + 计数归并） |
| `web/js/api.js` | 新增 `adminCheck` |
| `web/js/main.js` | 口令改为先校验再落地；`forbidden`/`service_configured` 自动清口令；启动时静默自检；`body.is-admin` |
| `web/styles.css` | `.btn` 不折行；管理态隐藏本地徽标；≤360px 顶栏收紧 |
| `tests/admin.test.mjs`（新） | 9 项：resetPlan 两组、check 三态、未配置四端点、错口令无副作用、软删语义、重置保留范围、重置计数幂等、真实种子两次幂等 |
| `dev/memory-db.mjs` | `createMemoryRuntime({ adminToken })` 可注入 `null` 以复现「未配置」 |

## 5. 单测

`node --test tests/*.test.mjs` → **67 tests / 67 pass / 0 fail**（58 → 67）。原始输出 `evidence/unit-tests-p2d3-admin.txt`。

## 6. 偏离与未覆盖

**偏离 1：新增 `POST /admin/check` 端点。** 任务包没有要求新端点，但不加就只能靠「首次删除失败」才知道口令对不对（F1），错误口令也必然导致卡死（F2）。该端点只做常量时间比较，成功返回 `{ok:true}`，不写库、不返回任何配置信息。**云端部署时需要同步发布**，请在四端点云端联调时一并覆盖。

**偏离 2：管理态隐藏「本地演示」徽标。** 这是 localhost 专属提示，与管理入口同时出现才会挤爆 390px 顶栏；管理态本身只在本地/自测出现。

**偏离 3：`/admin/reset` 语义收紧为「回到种子状态」。** 具体是：带活跃示例卡的自由钉保留、`cardCount` 按活跃示例卡重算。若作者用管理删除删过某张示例卡，重置**不会**复活它（当前仍是软删状态），这一点需要中枢确认是否要改成「重置一并复活示例卡」。

**未覆盖**：① 云端真实 `ADMIN_TOKEN` 与四端点（不在本包）；② 图片卡经管理删除后的 storage 回收在内存夹具验证，云端对象存储需复测；③ 限频达阈值时的管理删除（管理删除不计入限频，未专门实测）；④ 多标签页并发管理（后写覆盖前写的场景未测）。

## 7. 阶段 B 闸门检查（不通过，未开工）

| 条件 | 现状 | 结论 |
| --- | --- | --- |
| `config.js` 填 `amapJsKey` / `amapSecurityJsCode` | 均为空串 | 未满足 |
| `mapProvider === 'amap'` | 仍 `'stub'` | 未满足 |
| `data/pois.json` 的 `coordinateSource === 'amap-poi'` | 12/12 仍 `'pending'` | 未满足 |

按要求不自填 Key、不做任何云端操作，停在此处等作者完成两步（填 Key + 跑 `scripts/poi-search.mjs` 写回坐标）后继续阶段 B。
