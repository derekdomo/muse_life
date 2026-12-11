# Data Plan

No external data sources: the artifact is populated by user input and its own actions. If that changes, finalize the plan again with a `data_plan` object carrying the `markdown` body.

## L2.1 来源、公式与缺失项（2026-12-10）

呈现层审计覆盖 13 个用户可见结论/状态表面，每处紧邻一份可展开的「来源、公式与缺失项」（原生 `<details>/<summary>`，默认折叠）：加载状态、账本不可用状态、无权查看状态、周窗口与截止时刻、操作结果通知、已记录覆盖与覆盖状态、未覆盖与尚未到来、分类时长占比与重叠、记录表单校验与冲突判定、本周记录列表与过滤、自述重点与实际记录对照、累计覆盖与有记录周数、每周积累曲线与逐周列表（含空态与部分数据分支；条件表面随其分支出现）。

口径全部按生产代码如实写明，未改任何公式/阈值/数据/schema/权限：唯一数据源是本账本手动记录（）与勾选重点（）；覆盖为洛杉矶周（周一 00:00 起）裁剪后时间轴并集，分类时长为裁剪后原始相加、占比分母为分类时长之和、重叠差额含同分类重叠，完整覆盖容差 1 秒，未覆盖/尚未到来按服务端当前时刻，累计不限于曲线最近 12 周，曲线无记录周粗线点为 0 而分类线断开，重点只存一份当前值不按周保存。时长/百分比取整、31 天与 60 秒校验、最近 5 笔/4 周折叠上限均写明。本 app 没有，也没有带目标数值的，各说明如实标注；录入渠道、历史重点、缺口实际用途、异常原因等代码未记录项写「未记录/无法确认」。动态缺失项（无记录分类/重点/周、隐藏笔数等）只读现有 payload 呈现，不触发 mutation。

验证：`validate-l2-provenance.mjs` 静态交叉锁定说明常量/阈值与生产代码并含变异翻红检查。

## L2.3 mutation 三态（2026-12-10）

全量清单（验证器锁定三集合，新增 action/调用未分类即翻红）：用户写操作 4 个——`addEntry`、`updateEntry`（同一表单）、`deleteEntry`、`setPriorities`；只读 1 个——`getDashboard`；客户端不调用（初始化/回调/调度）0 个（本 app 无此类 action）。无 fetch/XHR/localStorage 等其他写通道。

三态规则：每个写操作在操作处以符号+文字显示「◐ 保存中…/删除中…」（按钮同时禁用）、「✓ 已保存：…」、「⚠ 失败说明」，不只靠颜色；抛错与业务拒绝（`ok !== true`：forbidden/conflict/stale_conflict/deleted/not_found/future_interval/invalid_range/unavailable）一律判失败，不静默、不当成功。原页头全局通知改为各操作处本地状态；新增/修改成功与删除成功/终局失败放在区块层，表单、行或整表因 refetch 卸载都不丢提示。失败保留草稿/勾选/删除确认原样。

重试与例外：可重试失败快照失败参数并给出明确重试按钮——表单重发失败草稿原样（同一 requestId，账本台账回放不重复；conflict 先换新键），草稿一旦被改动重试按钮消失、走正常保存；删除确认自带一个 requestId，重试原样重发同一键；重点为 upsert，重发失败选择原样。例外明说：stale_conflict 不是盲重试，展示当前存行、再点保存即显式确认覆盖；deleted/not_found 终局拒绝明说原样重试也不会成功，表单提供「改为新的一笔（保留草稿内容）」、删除明说不用再重试；invalid_range/future_interval/时间不完整先改再保存；forbidden 不给重试。纯本地状态明示：草稿与重点勾选只存在本页、看到「✓ 已保存」前不入库；周切换/过滤/展开为纯视图状态。

纯客户端呈现层：未改公式、口径、阈值、数据、schema、migration、权限、服务端状态机与页面结构。验证：`validate-l2-mutation-states.mjs` 静态锁定清单/三态/保留/重试/终局并含 10 个真实执行的变异翻红。局限：按切片要求未实机触发任何真实保存/删除，pending/saved/error 渲染为静态锁定；传输失败后服务端是否已提交页面无法确认，文案如实写「可能」并靠同一 requestId 回放兜底。
