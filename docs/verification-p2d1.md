# P2-D1 验证报告 —— 路过 · 白云山

日期：2026-11-23。范围：P2-D1（Sites 初始化、护栏、管理接口、前端脚手架 + stub 地图、种子骨架）。
唯一事实来源：`../路过白云山-开发计划.md`（v1.1）。

## 1. 单元测试（40/40 通过）

运行：`node --test tests/*.test.mjs`（Node v22；完整输出见 `evidence/unit-tests-p2d1.txt`）。

| 文件 | 数量 | 覆盖 |
| --- | --- | --- |
| tests/image.test.mjs | 7 | JPEG/PNG/WebP 魔数与尺寸解析、伪类型拒绝、**GPS EXIF 剥离**（三种格式注入 GPS EXIF → strip 后 hasExif=false 且图像数据段保留）、5MB 上限 |
| tests/guardrails.test.mjs | 10 | 500 码点上限（含 emoji）、关键词拦截、名称 ≤12 字、小时 5/日 20 限频判定、ipHash 为 SHA-256、常量时间比较 |
| tests/geo.test.mjs | 6 | 边界校验、haversine 距离、缩放吸附半径（≥16→30m / 14–16→60m / <14→120m）、自由钉 ≤10m 复用判定 |
| tests/routes.test.mjs | 14 | 四端点 + **上传含 GPS EXIF 的测试图 → 断言存储对象与服务端出图均无 EXIF**、限频 429、关键词 400、伪类型 400、公开响应无 ipHash、admin 403/删除/重置（保留 POI 与种子）/seed 幂等、路由边界 400/404/405 |
| tests/poi-contract.test.mjs | 3 | POI 搜索契约：无 Key 返回 key_required 且不发网络请求、ok 坐标解析、api_error/not_found 分支 |

## 2. 浏览器实测（stub 模式端到端）

详见 `evidence/browser-verification-p2d1.md`。通过：落钉→吸附确认→sheet→提交文字卡（201，入线程/光晕升级/最新流/toast）；自由钉新钉命名；≤10m 复用提示与切换；图片卡（canvas 重编码→提交→服务端出图加载）；XSS 文本转义；公开响应无 ipHash。
发现并修复 1 个缺陷：CSS `display:flex` 覆盖 `hidden` 属性 → styles.css 增加 `[hidden]{display:none!important}`。

## 3. Sites 实测结论（计划 §12-5）

云端操作全记录见 `evidence/sites-cloud-operations-p2d1.md`。

- **初始化**：引导 prepare（静态草稿，未发布）→ ensure_backend（database/functions/storage，function_backend）→ 迁移 → 完整 prepare，一次通过。站点默认 **private**，全程未公开发布。
- **迁移流程**：`create_database_migration` 返回 validated 计划（规范化 SQL + changes 清单，可审阅）→ `apply` 异步 operation → 成功后目录 **stale，需显式 `refresh:true`** 再读取得新 schemaRef。受限 SQL 子集实测：text/integer/boolean/timestamptz、DEFAULT、PRIMARY KEY、REFERENCES、普通索引均被接受；坐标用 text 存储（无 numeric 类型），API 层转 Number 输出，符合 §4.1。
- **配额/限制**：Storage 单文件 10 MiB（应用自限 5 MB）；Storage 不限 MIME（应用层魔数校验兜底）；Secret 值缺失会精确阻塞发布（blocker 指名 ADMIN_TOKEN），草稿本身就绪与依赖就绪分离报告。
- **Function 依赖**：`databaseAccess=read_write` + 迁移后 schemaRef 绑定成功；`secretNames=[ADMIN_TOKEN]` 声明成功，值由作者在站点设置页填写（agent 无写值工具，host.secretValueInput=true）。
- **草稿预览不执行 Function**：四端点联调必须经私有发布（已获作者批准，受众保持 private）。

## 4. 四端点云端实测

状态：**待 ADMIN_TOKEN 填写后私有发布执行**（草稿 action 2D6387A2-090B-4B5E-907E-056FBFF0F747 已保留）。
计划项：GET /anchors、GET /cards（anchorId/feed）、POST /card（文字/图片/限频/EXIF）、POST /admin/delete、/admin/reset、/admin/seed；真实客户端 IP 头（x-forwarded-for）来源核验。

## 5. Key 与外部依赖清单（不阻塞已交付部分）

| 依赖 | 用途 | 现状 | 解除动作 |
| --- | --- | --- | --- |
| AMap JS API Key（Web 端） | 真实底图 | 缺；stub 适配器已可完整演示 | 作者申请后填入 `web/js/config.js`（mapProvider:'amap', amapJsKey），无需改业务代码 |
| AMap Web 服务 Key | POI 真实坐标（scripts/poi-search.mjs） | 缺；data/pois.json 为显式标注的示意坐标 | `AMAP_WEB_KEY=... node scripts/poi-search.mjs` 写回真实坐标（coordinateSource='amap-poi'） |
| ADMIN_TOKEN（Sites Secret） | 管理接口 | 名称已声明，值待作者设置页填写 | 填写后复用现有草稿 action 私有发布 |
| 附录 A POI 清单确认 | 种子数据 | 12 处已录入（含可选鸣泉居），自由钉种子三选二（山径橘猫/半山亭子） | 作者/中枢确认 |
| Deno 运行时（本地） | `deno check functions/index.ts` | 本机未安装；routes.mjs 已经 Node 全量测试，index.ts 为薄封装 | 可选：安装 Deno 后补跑类型检查 |

## 6. 与计划的偏离（均为物理层适配，API 契约不变）

1. anchors/cards 增加物理 `status` 列（软删除）：平台注入 SDK 仅实证 select/insert/insertIfAbsent/update，未实证 delete；删除/重置用状态翻转实现，公开查询过滤 active。
2. 坐标 lng/lat 以 text 存储（迁移 SQL 无 numeric），API JSON 输出 Number，符合 §4.1/4.2。
3. 限频用「按 ipHash 取最近 20 条 + JS 时间窗过滤」而非范围查询（未实证 gte/lte）；小时 5/日 20 语义不变。
4. 新增 `POST /admin/seed`（Admin Token 保护，走同一套护栏，isSample 强制 true，幂等）：种子注入骨架的执行通道，属 §4.3 管理面的最小扩展。
5. 服务端「重编码」以字节级元数据剥离 + 魔数/尺寸校验实现（无图像编解码器可用）；客户端 canvas 重编码为第一重剥离，双保险满足 EXIF 要求。

## 7. 安全自查

- 公开响应（/anchors、/cards、/image）不含 ipHash、存储路径、原始错误细节；单测断言。
- 卡片文本前端一律 textContent 渲染；浏览器实测 XSS payload 转义通过。
- 真实 Admin Token 不入仓库/日志：仓库内仅 dev/ 夹具值 `dev-fixture-token-not-real`（显式标注非真实，仅本地内存运行时使用）；真实值只存在于站点 Secret 设置页。
- 未触碰 thought-atlas/、~/.thought-atlas、~/.codex。