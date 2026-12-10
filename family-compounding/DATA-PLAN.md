# Data Plan

No external data sources: the artifact is populated by user input and its own actions. If that changes, finalize the plan again with a `data_plan` object carrying the `markdown` body.

## L2.1 来源、公式与缺失项（呈现层）

- 唯一账本来源是本 app 数据库：`family_activities`（活动日期、类型名快照、可空时长、可空备注、服务端写入的手动/聊天记录来源）、`activity_types`（当前类型行），以及保存判定时使用的请求键账本。不读外部日历、外部账户或公开网络数据。
- 客户端在 7 个用户可见表面紧邻提供可展开的「来源、公式与缺失项」：读取状态（读取中/失败/无权）、总览、手动记录与保存状态、每周积累、月历、最近记录、管理活动类型。折叠区的说明入口与折叠摘要同时可见；月历说明跟随当前查看月份，表单说明跟随当前未保存草稿。
- 说明只复述生产代码实际执行的窗口与口径：今天按 `America/Los_Angeles`；汇总只计活动日期不晚于今天的行；空时长保持未知；周一至周日分周且近 4 周取最后最多 4 个周点；日历按完整日期计数；最近记录按 id 降序取最多 30 条、界面默认 5 条；类型预置、校验、请求键与状态分支按服务端和 `saveOutcome.ts` 的现行规则。
- 文字标签按实际适用区分【原始记录】【派生值】【自设值】；本 app 没有【推断值】或【计划值】，未来日期已存行不冒充计划，未记录活动、录入时刻、逐行时区、旧来源原因等无法由 payload 判断的项目如实写未记录/无法确认。
- 本轮只改呈现与说明层，不改公式、数据口径、阈值、数据、schema、权限或页面结构，不触发 mutation。`validate-l2-provenance.mjs` 静态交叉锁定说明与生产常量/公式，并用变异检查证明关键检查会翻红。
