# P2-D1 Sites 云端操作记录

日期：2026-11-23（UTC 时间见各操作）。账号环境：qoder-cn / cn / prod，Desktop。

## 资源标识

| 项 | 值 |
| --- | --- |
| projectId | 01a20639-4377-77b1-a1e2-19794b3e6dbb |
| siteId | 01a20639-437a-7d74-ba8b-571d654340e8 |
| host | luguobaiyun-2mkjbrbikee.qoder.zone |
| access_mode | private（全程未改为 public，未做公开发布） |
| 引导 prepare actionId | 96CE49A2-596F-4C2A-97B3-E7B12D9F73BE（静态引导草稿，保持未发布） |
| 完整草稿 actionId | 2D6387A2-090B-4B5E-907E-056FBFF0F747 |

## 操作时间线

1. `get_context`：local.sites 为空，无既有绑定；host.secretValueInput=true（设置页可填 Secret）。
2. `prepare_site`（引导，webDirectory=web，slug=luguobaiyun）→ descriptorStatus=pending → `get_publish_status` 后 ready；站点创建，access private。
3. `get_site(include=backend)`：backend disabled。
4. `ensure_backend`（requestId CEB96431-36CF-4835-825D-AA639825E5B5，capabilities database/functions/storage，databaseAccessModel=function_backend）→ operation 01a20639-914f-7697-b06e-d3d18ba45f82 → succeeded（provision_backend、initialize_database 两步）。
5. `get_site(include=backend,storage)` 独立核验：三能力 ready；Storage file_size_limit=10485760（10 MiB），allowed_mime_types=[]（不限类型，应用层自行校验），management_available=true。
6. `get_database_schema`：空库，取得初始 schemaRef。
7. `create_database_migration`（clientMigrationId 2E92755E-A213-4441-84E3-370105903339，requestId 6857EE17-DC5A-4EC6-BF92-A5729A64B30B，accessPolicies=[]）→ migration 01a20639-ffee-7481-b2ef-1f7ae4566c2f，state=validated；changes 与 schema.sql 完全一致（anchors 8 列、cards 9 列、3 个索引）；function_backend 模板自动附加 authenticated 全操作策略。
8. `apply_database_migration`（requestId 5AC51EFE-B0D2-4CA8-A687-62AD9436113A，confirm=true）→ operation 01a2063a-2145-723e-b531-b1288c87e393 → succeeded。
9. 迁移后首次 `get_database_schema` 返回 stale=true → `refresh:true`（requestId BCFF254C-93F8-4A2C-B8AE-8A7A38E3189C）→ operation 01a2063a-64ba-739b-b26f-7328c4cfff99 succeeded → 再读：anchors(8 列/1 索引)、cards(9 列/4 索引含 PK)，取得新 schemaRef。
10. 完整 `prepare_site`（actionId 2D6387A2-090B-4B5E-907E-056FBFF0F747，webDirectory=web，functionDirectory=functions，databaseAccess=read_write，schemaRef=迁移后引用，secretNames=[ADMIN_TOKEN]）→ verificationOperation 01a2063a-c1d2-78ac-99d4-62ba40c7023b succeeded，preparation ready。
11. `get_publish_status`：artifactReady=true，dependenciesReady=false，blocker `sites_secret_not_ready`（ADMIN_TOKEN state=missing）→ 已通知作者在站点设置页填写；草稿与 action 保留，填写后复用同一 action 继续。

## 实测结论（§12-5 相关）

- **迁移流程**：create（validated，返回规范化 SQL 与 changes）→ apply（异步 operation）→ 目录 stale 需显式 refresh → 再读核验。全程无报错；SQL 受限子集（text 坐标、无 CHECK/触发器）被接受。
- **配额/限制观察**：Storage 单文件上限 10 MiB（应用自限 5 MB 更严格）；Secret 名称声明后值缺失会精确阻塞发布（blockers 指名 ADMIN_TOKEN），不会静默通过。
- **Function 依赖声明**：databaseAccess=read_write + schemaRef 绑定成功；草稿 artifactReady 与依赖就绪分离报告。
- **私有发布**：站点默认 access private；本次联调发布（待 Secret 后执行）不改变受众，非公开发布。