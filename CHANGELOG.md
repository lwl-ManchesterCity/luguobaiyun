# CHANGELOG

## 2026-11-23 · P2-D1 交付

- Sites 初始化：站点「路过 · 白云山」（luguobaiyun-2mkjbrbikee.qoder.zone，private）；database/functions/storage 开通（function_backend）；schema.sql 迁移应用并核验（anchors/cards + 3 索引）；完整草稿（web + functions + read_write + secretNames ADMIN_TOKEN）就绪。**未公开发布**；私有发布待作者填写 ADMIN_TOKEN 后继续（草稿 action 已保留）。
- 服务端护栏：文本 ≤500 码点 + 关键词过滤；图片 jpg/png/webp ≤5MB 魔数/尺寸校验；ipHash 限频小时 5/日 20；EXIF 双剥离（客户端 canvas 重编码 + 服务端字节级剥离）。40 项单测全绿，含「GPS EXIF 测试图 → 存储对象无 EXIF」断言。
- 管理接口：/admin/delete、/admin/reset（保留 POI 与种子）、/admin/seed（幂等注入通道）；Admin Token 常量时间比较，值仅存站点 Secret。
- 前端脚手架：stub 地图适配层（AMap 适配器骨架待 Key）；落钉→吸附确认→sheet→发布全链路浏览器实测通过；光晕热度、全山最新流、线程抽屉、XSS 转义、图片卡链路。修复 `hidden` 被 CSS display 覆盖的缺陷。
- 种子骨架：scripts/poi-search.mjs（AMap Web 服务契约 + 无 Key stub）、scripts/seed.mjs；data/pois.json（附录 A 12 处，示意坐标显式标注）、data/seed-cards.json（18 张示例卡，含山径橘猫自由钉）。
- 文档与证据：docs/verification-p2d1.md（Sites 实测结论、Key 依赖清单、偏离说明）；evidence/（单测输出、浏览器实测、云端操作记录）。