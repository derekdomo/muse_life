# Data Plan

No external data sources: the artifact is populated by user input and its own actions. If that changes, finalize the plan again with a `data_plan` object carrying the `markdown` body.

## L2.1 来源、公式与缺失项（呈现层）

- 唯一账本来源是本 app 数据库：`family_activities`（活动日期、类型名快照、可空时长、可空备注、服务端写入的手动/聊天记录来源）、`activity_types`（当前类型行），以及保存判定时使用的请求键账本。不读外部日历、外部账户或公开网络数据。
- 客户端在 7 个用户可见表面紧邻提供可展开的「来源、公式与缺失项」：读取状态（读取中/失败/无权）、总览、手动记录与保存状态、每周积累、月历、最近记录、管理活动类型。折叠区的说明入口与折叠摘要同时可见；月历说明跟随当前查看月份，表单说明跟随当前未保存草稿。
- 说明只复述生产代码实际执行的窗口与口径：今天按 `America/Los_Angeles`；汇总只计活动日期不晚于今天的行；空时长保持未知；周一至周日分周且近 4 周取最后最多 4 个周点；日历按完整日期计数；最近记录按 id 降序取最多 30 条、界面默认 5 条；类型预置、校验、请求键与状态分支按服务端和 `saveOutcome.ts` 的现行规则。
- 文字标签按实际适用区分【原始记录】【派生值】【自设值】；本 app 没有【推断值】或【计划值】，未来日期已存行不冒充计划，未记录活动、录入时刻、逐行时区、旧来源原因等无法由 payload 判断的项目如实写未记录/无法确认。
- 本轮只改呈现与说明层，不改公式、数据口径、阈值、数据、schema、权限或页面结构，不触发 mutation。`validate-l2-provenance.mjs` 静态交叉锁定说明与生产常量/公式，并用变异检查证明关键检查会翻红。

## L2.3 mutation 三态（呈现层）

- 全量清单（服务端 6 个 action，`validate-l2-mutation-states.mjs` 锁定集合与客户端 `api.*` 调用集合防漏）：用户写操作 4 个——`addActivity`、`deleteActivity`、`addType`、`deleteType`；只读 1 个——`getDashboard`（首次读取的预置类型初始化是服务端既有内部行为，不是用户 mutation，本轮未改）；客户端不调用 1 个——`recordFamilyActivityFromChat`（聊天代记入口，页面三态不适用，其回执语义未改）。无用户启动的长任务。
- 三态规则：每个用户 mutation 紧邻操作处有符号+文字——◐ 进行中（saving）、✓ 已保存/已删除（saved）、⚠ 失败/未保存（error），不只靠颜色。抛错（网络）与业务拒绝（`forbidden`、`failure="internal"`、`ok=false` 已不存在、保存的 conflict/deleted/future/invalid）都判失败或终局拒绝，不当成功、不静默。`addActivity` 沿用 `saveOutcome.ts` 既有状态机语义，只补符号、例外文案与重试按钮：ok/duplicate 为 ✓，deleted 终局拒绝显 ⚠ 未保存。
- 失败保留与重试：瞬时失败（internal/网络）保存确切失败参数并提供「原样重试」按钮（保存同请求键不重复计数；删记录/删类型同一 id；加类型同一名称，同名不重复添加），草稿、选择与输入保留。例外明说：conflict 走既有「作为新的一条保存」；deleted 原请求键不能复活、键已轮换、须明确再保存；future/invalid 须改日期；forbidden 须换所有者身份；已不存在（notFound 形态的 `ok=false`）原样重试不成立，改提供「重新读取账本」。网络无返回时明说是否落账无法确认。
- 删除成功提示不随行卸载丢失：删记录的 ✓ 行放在「最近记录」区级状态（空列表也在），删类型的 ✓ 放在类型管理器级状态。纯本地状态明示不保存：未保存草稿与新类型输入只留在这次打开的页面；展开/收起、翻月、查看全部为页面内状态，未声称保存。
- 本轮纯客户端呈现层：不改公式、数据口径、阈值、数据、schema、migration、权限、状态机语义、页面结构与服务端逻辑；未触发任何真实 mutation。局限：验证为静态接线锁定+变异翻红与既有合成验证器回归，未实机触发真实保存/删除路径；网络失败后服务端是否已落账只能靠原样重试/重新读取确认，界面不猜测。
