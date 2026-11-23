# 阶段 B 预备 · 6 条 pending POI 诊断与补坐标清单

<sub>只读诊断，未写入任何坐标；`AMAP_WEB_KEY` 仅在作者终端使用。</sub>

## 1. 现状

`data/pois.json` 12 处 POI：6 处已由 `amap-poi` 写回，6 处 `lng/lat = null`（另有 `stub` 示意坐标）。

| id | 名称 | searchName | 已写入? |
| --- | --- | --- | --- |
| a_yerengu | 野人谷 | 白云山野人谷 | pending |
| a_longhugang | 龙虎岗 | 龙虎岗 | pending |
| a_guangzhoubeilin | 广州碑林 | 广州碑林 | pending |
| a_huangpodong | 黄婆洞水库 | 黄婆洞水库 | pending |
| a_yunluo | 云萝植物园 | 云萝植物园 | pending |
| a_main_entrance | 白云山风景名胜区（主入口） | 白云山风景名胜区南门 | pending |

已成功样本说明基线可用：`山顶广场` 用带前缀关键词 `白云山山顶广场` 命中并取回了 `山顶广场`；`景泰坑` 取回的是 `景泰坑(公交站)`（盒内、可接受，但说明 `pois[0]` 未必是最贴切的类型）。

## 2. 原查询逻辑的结构性弱点（`scripts/poi-search.mjs` 改前）

1. **单关键词**：直接用 `searchName ?? name` 打 `place/text`。带「白云山」前缀或「南门」后缀时召回敏感——高德注册名未必含这些词，`keywords` 越长越容易 0 命中。
2. **`pois[0]` 直取**：没有位置校验。同名 POI 在别的区/别的城市时（`citylimit` 只限广州），会把错误坐标直接写库。
3. **无兜底检索**：文本检索未命中时没有 `place/around` 以白云山为圆心补搜。
4. **无节流/重试**：6+ 条连续请求，个人 Key 的 QPS 上限可能触发 `api_error`（如 `10021`）被静默跳过；网络抖动同样归类为失败。

## 3. 逐条诊断（结合名称特征）

| id | 可能原因 | 建议 query（按序） | 兜底 |
| --- | --- | --- | --- |
| a_yerengu 野人谷 | 景点子点可能未收录，或注册名不含「白云山」 | `野人谷` → around(圆心,4km) | 管理员点选（黄婆洞水库东侧山谷） |
| a_longhugang 龙虎岗 | 山岗地形点，高德更可能收录同名道路/公交站 | `龙虎岗` → around | 管理员按山岗位置点选（注意排除公交站类结果） |
| a_guangzhoubeilin 广州碑林 | 可能注册为「白云山碑林」「广州碑林(白云山)」 | `广州碑林` → `碑林` → around | 管理员点选 |
| a_huangpodong 黄婆洞水库 | 注册名可能省略「水库」 | `黄婆洞水库` → `黄婆洞` → around | 管理员点选 |
| a_yunluo 云萝植物园 | 新开园区，地图数据可能滞后或命名含「广州市」 | `云萝植物园` → around | 管理员点选 |
| a_main_entrance 主入口 | `门` 类 POI 命名不稳定（南门/售票处/入口） | `白云山南门` → `白云山风景名胜区`（取最南端入口） → around | 管理员点选南门 |

`龙虎岗`/`野人谷` 这类自然地形点、以及 `白云山风景名胜区南门` 这类入口点，是高德 POI 库覆盖最不稳定的一类；若作者重跑后仍 `not_found`/`out_of_area`，直接走管理员点选最省时间。

## 4. 已落地的查询逻辑改进（仅改脚本，未写坐标）

`scripts/poi-search.mjs`（`searchPoi` 单关键词契约保持不变，`tests/poi-contract.test.mjs` 全绿）：

- `keywordCandidates(poi)`：`searchName` → `name` → 二者去掉「白云山」前缀，去空去重。
- `pickBestMatch(matches, core)`：**名称相关性护栏**——命中名须含该轮查询核心词（keyword 去「白云山」前缀，空则回落 poi 核心别名），含核心词但以「店/公交站/地铁站」类后缀结尾的分支门店/站点排除（便利店≠植物园、山顶公园≠南门）；**盒外命中一律不用**；盒内取距白云山中心最近者。无名称相关命中返回 null，走 around 兜底（同样适用护栏），最终落 `not_found`/`out_of_area` 交作者点选，绝不退化为纯距离择优。
- `searchPoiMatches` / `searchAround`：文本检索保留全部合法命中；未命中时以白云山中心为圆心、半径 4km 走 `place/around`。
- `resolvePoiCoordinate`：候选逐词检索；`api_error`/`http_error`/`network_error` 暂停 1.2s 重试一次；词间 350ms 间隔；最终状态区分 `not_found` / `out_of_area` / `api_error`。
- CLI 写回条件不变：仅 `ok` 时写 `lng/lat/coordinateSource/amapPoiName`；作者终端重跑即可。

新增单测 `tests/poi-resolve.test.mjs`（7 条）：候选去重、盒内择优、全量命中解析、盒外→around 兜底、限频重试、全落空不猜坐标、无 Key 不触网。

## 5. §B7 待作者管理员点选补清单

> 重跑命令（作者终端，需 `AMAP_WEB_KEY`）：`node scripts/poi-search.mjs`
> 仍失败的条目按下表由管理员点选补写 `lng/lat`（`coordinateSource` 建议 `author-pick`，本地夹具会按真实坐标对待并要求 `coordinateSource ∈ {amap-poi, manual, author-pick}`）。

```
待补坐标（6 处，按建议优先级）：
1. a_yerengu        野人谷          建议 query: 野人谷        / around
2. a_longhugang     龙虎岗          建议 query: 龙虎岗        / around（排除公交站）
3. a_guangzhoubeilin 广州碑林       建议 query: 广州碑林 → 碑林 / around
4. a_huangpodong    黄婆洞水库      建议 query: 黄婆洞水库 → 黄婆洞 / around
5. a_yunluo         云萝植物园      建议 query: 云萝植物园     / around
6. a_main_entrance  主入口(南门)    建议 query: 白云山南门 → 白云山风景名胜区 / around
```

全部 12 处就绪（`coordinateSource` 为 `amap-poi` 或作者手动补）后，阶段 B 第 1–6 项正式联调按 `scripts/verify-amap.mjs` 重跑（届时 `/__dev/coords` 的示意坐标锚点应为 0）。

## 6. 点选补坐标已落地（跟进单）

- CLI 失败输出补齐诊断字段：`infocode`/`info`（如有）+ `via`/`attempts`，可区分 `10001`（Key 类）与 `10021`（限频）等根因；`ok`/`cached` 写回契约不变。
- `POST /functions/v1/app/admin/poi-coordinate`（`x-admin-token` 常量时比较）：校验有限数 + 山界盒（盒外 `out_of_bounds` 拒收），仅 `kind=poi` 可补；云模式更新 `anchors` 表，本地模式同步写回 `data/pois.json`（`coordinateSource='author-pick'`）并从 `/__dev/coords` 摘除示意标记。
- 管理面板（`?admin=1` → 管理按钮）新增「POI 坐标补写」区：pending 列表 → 去点选（复用落钉交互）→ 保存 → 回执 toast。截图见 `evidence/author-pick/`。
- 本地 dev 服务器 `ADMIN_TOKEN` 改由作者终端 env 注入（`ADMIN_TOKEN=… node dev/local.mjs <port>`）；未设时维持夹具现状。