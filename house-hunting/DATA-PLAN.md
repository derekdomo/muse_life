# Data Plan

## Context provenance
- “主要看Santa Clara的，或者说反正就是南湾的吧，南湾的single family house，然后价格在两个million到三个million。要求是周围环境要好，离大陆不要挨着大陆，然后再有一个是学区不要太差，或者说离那种好的私校近一点也是可以的。”（用户此前明确的区域、房型、预算、安静街道与学校偏好；“大陆”按已向用户说明的“大路/高速”理解。）
- “把 Sunnyvale 和 Cupertino 也筛一轮”（用户把范围扩展并锁定为 Santa Clara、Sunnyvale、Cupertino。）
- “给我一个每周的 report，就是 artifact……综合考虑性价比、居住环境、房子新的程度、大小……三 B 以下不能接受……百分之三十 down pay……principal 加 interest”（当前请求；决定周报、3+ 卧室硬条件、综合排序和按 30% 首付计算月供。）
- 2026-09-19 的父对话研究给出了 14 套 Redfin 短名单及逐套地址、挂牌价、卧卫、面积、年份、学区、噪音/道路、挂牌天数、降价与原始 Redfin URL；其中综合前三为 880 Lansdown Ct、7536 Dumas Dr、835 Poplar Ave。该快照将作为首次加载的真实、注明日期的数据，之后由每周研究刷新替换。
- 父对话同日利率计算采用 30 年 jumbo 固定利率约 7.2%、30% 首付；网页搜索再次找到 2026-09-16 Bankrate 数据（30 年 fixed jumbo 7.13%）和 2026-09-18 全国 30 年固定 7.09%。首期快照沿用 7.2% 的保守 jumbo 估算，并清楚标注本金+利息、不含地税/保险/HOA。

## Tested sources
### Redfin listing pages via `ctx.tool.web_search`
**Used by**: weekly `refreshReport` research action, with results saved by `ingestResearch`; initial snapshot retains exact Redfin URLs from the completed parent research.
**Test command**: `bun /opt/hatch/skills/spaces/ts-runtime/dist/probe-ctx.js < /tmp/space2-probe-brief.ts`
**Sample output**: 7 results; included `7536 Dumas Dr, Cupertino, CA 95014 | MLS# ML82061358 | Redfin`, URL `https://www.redfin.com/CA/Cupertino/7536-Dumas-Dr-95014/home/784657`, snippet fields “Single-family”, “1959 Year Built”, “6,050 sq ft Lot Size”, “$1,967 Price/Sq.Ft.” and listing updated Sep 15, 2026. Also returned current Sunnyvale/Cupertino Redfin listing pages.
**Processing**: research agent filters to active single-family listings in the three named cities, $2M–$3M, 3+ bedrooms; it verifies each kept listing’s page, rejects highway/major-road adjacency, captures source URL byte-for-byte, then ranks on value, residential environment, condition/age, size, and schools/private-school proximity. Unknown fields remain null; listings are never invented.

### Mortgage-rate reporting via `ctx.tool.web_search`
**Used by**: weekly `refreshReport` research action and mortgage estimate calculations.
**Test command**: `bun /opt/hatch/skills/spaces/ts-runtime/dist/probe-ctx.js < /tmp/space2-probe-brief.ts`
**Sample output**: WSJ Buy Side result `https://www.wsj.com/buyside/personal-finance/mortgage/mortgage-rates-today-9-16-2026` reported “30-year fixed jumbo 7.13%” from Bankrate; Bankrate result `https://www.bankrate.com/mortgages/analysis/mortgage-rates-september-16-2026/` reported 30-year fixed 6.97%.
**Processing**: prefer a dated 30-year jumbo fixed rate when available because the expected loan size is jumbo; otherwise use a dated 30-year fixed national average and label it accordingly. Monthly P&I is computed deterministically as `P * r(1+r)^360 / ((1+r)^360-1)` with principal = price × (1 − down-payment percent). Taxes, insurance and HOA stay separate.

## Web-search sources
### Current Redfin listings and mortgage rates
**Delivered by**: `refreshReport`, with the multi-step result persisted through `ingestResearch`.
**Checked with**: real `ctx.tool.web_search` probes above returned usable Redfin listing URLs and dated mortgage-rate results; search snippets alone are not trusted for quiet-road and school judgment.

## Agent-task sources
### Weekly South Bay shortlist verification
**Delivered by**: `refreshReport` → `ctx.agent.spawnTask(..., { expectsAction: "ingestResearch" })` → `ingestResearch`.
**Checked with**: the parent conversation’s completed browser research on Sep 19, 2026 verified live Redfin pages, map context/noise, schools, listing status, price changes and exact URLs for the initial Santa Clara, Sunnyvale and Cupertino shortlist. The weekly agent repeats this browser/page-reading work because it cannot be done reliably from search snippets alone.

## Long-term data behavior
- **Refresh policy**: one silent weekly artifact-action schedule calls `refreshReport`; the page also exposes a manual refresh control. Cached report remains visible while a refresh is running.
- **Growth**: each accepted refresh replaces the current recommendation set and stores a bounded recent snapshot history; no fabricated user history or saved favorites are created.
- **Ordering**: active listings sort by composite recommendation score; city and minimum-size controls filter the visible set without changing source data. The 3+ bedroom rule is hard; no fixed minimum square footage is guessed, so the UI lets the user choose an editable threshold.
- **Time semantics**: each report and rate displays its source `as_of` time; listing dates are treated in Pacific time when the source provides a local date. Creation/update instants render viewer-local.

## Imagery
Imagery not needed: this is a fast, data-dense weekly comparison and mortgage decision surface. Accurate listing photos are property-specific and change with inventory; no durable, preflighted per-listing image set was provided, so the design is deliberately typographic rather than risking hotlinked, stale, or misleading photos.

## HH0.4 挂牌状态核验时间与状态分级（2026-11-03 新增）
- **新字段**：`listings.status_verified_at`（可空整数，Unix 毫秒）记录研究 agent 最后一次打开该房源页面确认挂牌状态的时刻；`0004` 加法 migration 新增，老行 null 兼容。研究 agent 回传每条房源时必须给出该时刻（无法确认时给 null，不得编造）；ingest 原样落库。
- **展示**：每条房源的状态旁必须同时出现核验时间文字，由服务端纯函数 `formatStatusVerifiedAt`（`server/src/rubric.ts`）按 America/Los_Angeles 渲染为「状态核验于 MM-DD HH:mm」；缺失/无效时诚实显示「核验时间未知」。状态文字带符号（● 在售 / ◐ 降级 / ■ 排除），不只靠颜色区分（色弱规则）。
- **状态枚举扩展**：`active / contingent / pending / unknown` 之外新增 `sold / off_market`（schema 层枚举放宽，SQLite text 不强制，老数据兼容）。
- **过滤层选择：getReport 层过滤**（而非 ingest 层）。理由：① ingest 的接受/仲裁语义是 HH0.2/HH0.3 已关闭判据，在 ingest 层丢弃会改变其接受计数与错误语义；② sold/off_market 行保留在库中（含所属报告期次），状态被经纪纠正后下一轮研究可直接复活，无需重查；③ 读取层过滤保证任何历史报告被重新打开时同样不展示已售房源。`getReport` 只返回 actionable（active）与 degraded 两组，sold/off_market 永不出现在推荐面。
- **降级分区**：contingent / pending / unknown 为 degraded 层，与 active 分区展示：独立分区标题、◐ 符号＋「降级展示 · 非可直接行动」徽章与文字说明，不进入推荐排名、不与 active 混排；`rankListings` 在服务端排序时也保证 degraded 恒排在全部 actionable 之后。

## HH0.5 排名 rubric 与分项分（2026-11-03 新增）
- **新字段**（`listings`，均为可空整数 0–100，`0004` 加法 migration，老行 null 兼容）：`score_hard_criteria`（硬条件）、`score_environment`（环境）、`score_school`（学校/私校）、`score_age_condition`（房龄/状态）、`score_space`（空间）、`score_price_comps`（价格/可比成交）。研究 agent 回传每条房源必须给出 `subScores`；无法评估的单项给 null，不得编造、不得用 0 冒充。
- **公开权重与公式**（实现于服务端零 import 纯函数模块 `server/src/rubric.ts`，client 只渲染、不自算）：权重为硬条件 20%、环境 20%、学校/私校 20%、房龄/状态 15%、空间 10%、价格/可比成交 15%（合计 100%）。总分 = 已提供分项的加权平均，按已提供项的权重之和重新归一（`round(Σ 分项×权重 / Σ 已提供权重)`），四舍五入取整。缺项只降低完整度（响应带 `scoreComplete` / `scorePresentCount`，UI 明示「已评 X/6」），不拉低总分；六项全缺时总分为 null，落库回退到 agent 的综合参考分（老行同此路径）。
- **排名**：ingest 落库时由 `rankListings` 按总分降序重算 `rank`（同分先比价格低者优先，再按回传顺序），分项分与总分一并存入 `listings`；degraded 层整体排在 actionable 之后，sold/off_market 以尾随 rank 入库保留、不进可见列表。
- **展示**：每条房源在「查看判断依据」展开区内渲染分项分明细（六项逐项分数或「未评分」＋完整度说明）。

## Rejected approaches
- **Tried**: using `ctx.tool.web_search` alone to populate every field.
  **Why rejected**: search returned useful Redfin URLs and some structured listing snippets, but not consistently enough for road adjacency, school quality, status, and complete comparison; weekly refresh therefore uses a browsing research agent and typed callback.
- **Tried**: treating 1,500 sq ft as an implied hard minimum.
  **Why rejected**: the user said “不能太小” but gave no number; the artifact keeps size visible and provides an editable minimum-area control instead of inventing a cutoff.
- **Tried**: displaying remote listing photos.
  **Why rejected**: dynamic listing image URLs were not supplied as durable preflighted assets; the artifact avoids unowned or misleading imagery.

## HH1 决策能力五项（2026-11-03 新增）
- **HH1.1 月成本透明估算**：口径实现于服务端零 import 纯函数模块 `server/src/decision.ts` 的 `monthlyCostBreakdown`（client 镜像同一公式渲染可编辑假设）：本金利息 = 30 年固定摊还（本金 = 房价 ×(1−首付%)，月利率 = 年利率/12，360 期）；地税 = 房价 × 年税率 / 12，年税率默认 **1.18%**（Santa Clara 县常用有效税率口径）；保险 = 房价 × 年费率 / 12，年费率默认 **0.20%**；HOA 沿用 `listings.hoa_monthly`。税率、保险费率、首付比例、年利率全部可在 UI 编辑，输入旁标注「默认 / 报告值 / 已修改」区分默认值与用户修改值。四项按月分项展示并求和；HOA 为 null（无记录/未知）时合计字段为 null，UI 显示不含 HOA 的小计并明示「无/未知 · 未计入合计」，绝不按 0 充数。页面与每套房源均醒目标示「估算 · 不含维修/装修」，页脚与假设说明区重申地税/保险是假设费率、不是实际账单。
- **HH1.2 对比模式**：用户勾选 **2–4 套**（`COMPARE_MIN=2`、`COMPARE_MAX=4`，超出后未勾选项禁用）进入对比；候选来自 getReport 已过滤的可见集合——sold/off_market 按 HH0.4 语义永不出现，contingent/pending/unknown 带降级标注（状态格显示「降级展示」）。固定对比列（`COMPARE_COLUMNS`，顺序固定、不可自定义）：价格、居住面积、占地面积、房龄（`listingAgeYears(yearBuilt, 当前年)` 推算，年份未知为 null）、学校（schoolSummary）、道路/噪音（environmentSummary）、挂牌状态、风险（caution ＋ HH0.5 分项分逐项摘要，已评 X/6）、月成本（HH1.1 同口径合计；HOA 未知时显示小计并注明）。缺失字段一律显示「—」，不猜测填充。
- **HH1.3 owner 决策状态**：三态 **互斥单选**——收藏（favorite ★）/ 排除（excluded ✕）/ 已看房（viewed ✓），再点一次清除为 null，界面明示「三选一」。新表 `listing_user_states`（`0005` 纯新增表，无 ALTER/DROP 既有表）：主键 `stable_key` = `listingStableKey(address, city)`（trim + 小写 + 空白归一的 `address|city`），`decision` 可空枚举，`updated_at` 时间戳。写入走新 action `setListingDecision`，沿既有 owner 门禁：`isOwner(ctx)` 为假时返回 forbidden 且零写入；getReport 仅对 owner 读者回传 decision 值（非 owner 一律 null，决策为 owner 私有状态），`viewerIsOwner` 供 UI 决定是否渲染标记控件。周更 ingest 不复制决策——决策按稳定键独立于报告期次存活，新一期房源行按同键自动沿用。价格/状态变化：ingest 落库前以稳定键匹配上一期已发布报告，`diffListingChanges` 判定变化后把上期值写入新行 `prev_price` / `prev_status`（未变或首次出现为 null），房源行明示「价格变化：上期 X → 本期 Y」「状态变化：上期 … → 本期 …」。被排除房源默认从主推荐与降级列表隐藏，UI 提供「显示已排除（N 套）」开关恢复查看。
- **HH1.4 看房核对清单**：固定六项（`buildViewingChecklist`，服务端构建、client 只渲染）：噪音、道路、采光、装修质量、屋顶/HVAC/电气、地块与 HOA。默认姿态为看房时亲自核实：噪音/道路引用 environmentSummary、装修质量引用 conditionSummary、地块与 HOA 引用 lotSqft/hoaMonthly，引用时标「报告数据」并注明来源段落；报告没有的项（采光、屋顶/HVAC/电气恒定如此；其余项在对应字段为空时）标「未核实」并显示固定文案「未核实 · 看房时亲自确认」，绝不写成事实陈述。
- **HH1.5 来源日期与 stale 标注**：`0005` 加法 migration 新增 `reports.rate_as_of`（利率来源日期）、`listings.school_source` / `listings.school_as_of`（学校评分来源/日期），均可空；研究 agent 回传时给出（无法确认给 null），ingest 原样落库，旧行保持 null 并诚实显示「来源未知 / 日期未知」。新鲜度由 `sourceFreshness` 按 **7 天阈值**（`STALE_THRESHOLD_MS = 7×24×3600×1000`，严格大于才算 stale，恰好 7 天仍 fresh；日期缺失/无效为 unknown）计算，getReport 回传 `rateFreshness` / 每房源 `schoolFreshness`；stale 时 UI 以「⚠ stale · 已超过 7 天」符号＋文字标注（不只靠颜色）。文案去「本周」化：标题与分区标签改为「报告日期：{真实日期}」「{N} 套进入短名单」，不再把旧期值称为本周。
- **不变约束**：HH0.4 状态核验语义、HH0.5 rubric 权重/公式/分项分口径、HH0.2/HH0.3 刷新与发布机制均未改动；本轮全部 schema 变更为加法（新列可空＋新表），无 DROP/DELETE/数据回填编造。

## L0.3 / L0.5 无权限 typed state 与错误文案（space-2，2026-12-10 新增）
- **授权语义不变**：`getReport` 公开读（owner-only 字段服务端裁剪：刷新 `taskId` 与 owner 决策值只给 owner，非 owner/访客一律 null，决策表甚至不查询）；`setListingDecision`、`initializeReport` 仅 owner（`ctx.viewer?.isOwner === true`）；`refreshReport` 为 owner 或调度平台通道（无 viewer 的 `space-action-…`）；`ingestResearch` 为 owner 或任务回传通道（无 viewer 的 `space-task-return-…`）。不扩大也不收紧。
- **L0.3 typed state**：每个写/触发 action 的无权限响应均为稳定的 `status: "forbidden"`，且守卫在任何 DB 读取 payload、写入、spawn/fetch 之前执行——直接调用 action 也零写入、零私密 payload。`initializeReport` 加法新增 `status: created | already_initialized | error | forbidden`，`ingestResearch` 加法新增 `status: saved | ignored | error | forbidden`，所有返回路径一致，原 `ok/created`、`ok/saved` 含义不变；已有的 `setListingDecision` / `refreshReport` forbidden 未改名。
- **L0.5 错误文案**：研究任务失败回调的自由文本 `error` 一律丢弃，只落库固定类别文案「研究刷新未完成，保留上一期报告」；刷新状态消息经 `safeRefreshMessage` 白名单（本服务端写入的固定文案 + 有界的「已更新 N 套房源」）才出服务端，旧行中的未知自由文本在读取时映射为固定文案。agent 后端不可用（含分享副本）时异常被吞掉、走同一固定错误文案的 CAS。生产源码无 console 日志、无原始异常 message/stack、无上游原始 JSON、无完整本地路径/密钥/个人数据；客户端错误提示均为固定中文文案。
- **验证**：`bun validate-l0-access-errors.mjs` 以真实 handler + 记录型 ctx/db 双替身覆盖 5 个 action 的权限矩阵（访客/非 owner/直调工具/错误平台通道）、typed forbidden 与零 db/spawn、公开读裁剪、固定失败文案、L0.5 源码扫描与守卫顺序，并真实执行 3 项变异（去 ingest 守卫、恢复原始失败文本、去 taskId 裁剪）要求全部翻转。不改刷新状态机、generation/claim、报告口径、schema/migration；未触发真实刷新、未写真实数据。

## L1.1–L1.5 持久同步状态（space-2，2026-12-10 新增）
- **单源语义**：本 app 只有一个外部源（周研究任务），`refresh_state` 即该源的独立状态行：`status: idle | running | success | error`（L1.1 新增 success）、`taskId`（owner-only 不变）、固定白名单 `message`（简洁结果「已更新 N 套房源」或固定错误类别文案，L0.5 不变）、`0006` 纯加法可空列 `last_attempt_at` / `last_success_at`（毫秒时间戳，无回填——旧行查无实据保持 null，页面显示「未知」，绝不从 asOf/updatedAt 推导）。
- **写入纪律**：刷新真正启动的原子 CAS（非 running 或 running 超 2 小时 stale 才落）同时戳 `lastAttemptAt`；并发双击中后到者 CAS 零行、复用运行中任务、不 spawn 第二个（L1.3）。只有真正应用并发布的 callback 才置 success——`lastSuccessAt` 与发布指针切换在同一条 claim/generation/status 条件 CAS 里，重复/晚到旧 callback 零行，改不了数据、指针或成功时间。失败 callback、结果不足/重复、spawn 失败一律置可重试 error 且不触碰 `lastSuccessAt` 与已发布报告；超时未 callback 沿既有 2 小时 stale 契约在读取时映射为可重试 error（存储行不回写），重试以新 generation 安全启动，旧 generation 晚到回传被 gate 忽略（L1.2/L1.3）。
- **L1.4 单源对应语义**：没有可独立成功的兄弟来源，「部分成功」对应为——任一次失败/超时后，最后一次成功值（已发布报告 + `lastSuccessAt`）完整保留并继续展示，失败状态与之并列显示，页面永不清空或回滚。
- **L1.5 展示**：页面分开标注「报告数据日期」（asOf，超过 7 天加「⚠ stale · 数据已超过 7 天」，与学校/利率同一 7 天口径；日期无效为 unknown 并明示无法判断）、「最后成功同步」、「本次尝试时间」（running 时）/「上次尝试时间」；状态为符号+文字（○ 未在同步 / ◐ 同步进行中 / ✓ 同步成功 / ⚠ 同步失败 · 可重试），不只靠颜色。客户端只按服务端持久状态渲染：running 时 5 秒轮询、非 running 即停，无固定时长定时器假装完成；刷新响应本身不宣称完成（仅 forbidden 需要提示）。无报告空态同样显示三时间。
- **不变约束**：owner/调度/任务回传通道门禁、taskId owner-only、generation CAS、claim 仲裁、原子发布指针、rubric/排序/房源字段均未改；schema 变更仅两列可空加法。验证：`bun validate-l1-sync-state.ts`（真实 handler + 内存 SQLite，4 项变异全翻转）；仓库 `validate-house-ingest.ts` 中发布结算期望由 idle 更新为 success（L1.1 契约变更的直接维护）。

## L2.1 结论旁的来源、公式/假设与缺失项（space-2，2026-12-10 新增）
- **审计结论**：已合规处未重做——学校/利率来源+日期+stale（HH1.5）、状态符号+核验时间（HH0.4）、月成本分项与 HOA 未知不计入（HH1.1）、清单报告数据/未核实（HH1.4）、同步三时间与未知（L1.5）、对比缺失「—」（HH1.2）。本轮只补缺口，纯 client 呈现，不改公式、口径、数据、schema、权限或刷新状态机。
- **文字标签**：全页区分原始字段 / 研究结论 / 评估分 / 估算值 / 派生值（状态仍符号+文字，不只靠颜色）。报告头新增「查看报告结论的来源与口径」：summary 为研究文本且逐句来源未记录（缺失项）、入选口径区分研究任务筛选与代码落库校验（Redfin 链接、$2M–$3M、3+ 卧、三城；独栋/安静度无字段可校验）、7 天 stale 严格大于口径。首选标派生值并写明取法（筛选后在售排名第一套）。
- **房源级**（既有「查看判断依据」内）：分项分逐项带权重（20/20/20/15/10/15，与 `rubric.ts` 交叉校验）、总分公式（已评分项加权归一四舍五入，缺项不按 0）、无分项时沿用回传综合评估分、排名口径（在售在前/总分降序/同分价低/回传顺序）、动态缺失分项；新增「来源、标签与缺失项」：原始字段清单（单价未重算、挂牌天数不按今天重算、降价为报告字段负值绝对值）、研究文本逐段来源未记录、状态分级与变化标记匹配（规范化地址+城市 vs 上一期，无标记不区分未变/首次）、本人标记非结论、该房源动态缺失项。月成本补摊还公式（360 期、月利率=年利率/12、税/险=房价×年费率/12），HOA 标原始字段；清单补采光/屋顶 HVAC 电气无字段恒未核实与占地/HOA 动态缺失。
- **计数与对比**：短名单/降级计数标派生值并写筛选与过滤口径；对比九列各带标签+来源/公式（房龄=当前年份−建造年份等），学校格附来源/日期/stale、状态格附核验时间、风险格缺 caution 写未记录。同步状态补来源与 2 小时 stale 映射说明。
- **验证**：`bun validate-l2-provenance.mjs` 静态锁定真实源码接线并与服务端口径交叉核对（权重、360 期、7 天、2 小时、落库过滤），含变异控制（删标签/来源/公式/缺失说明、改权重均翻红）；未触发刷新或任何 mutation，未读写真实数据。

## L2.3 所有 mutation 的 saving / saved / error（space-2，2026-12-10 新增）
- **全量审计**：客户端只有两个 mutation——`setListingDecision`（本人收藏/排除/已看房）与 `refreshReport`（仅启动；持久 running/success/error 为 L1 状态机，本轮只核对不重做）；`getReport` 为唯一查询，`initializeReport`/`ingestResearch` 客户端从不调用。可编辑贷款假设、城市/面积筛选、对比选择、显示已排除均为本地状态、无保存 action；假设说明补明「只在本页即时计算、不保存到报告，重新打开页面后回到默认值/报告值」。
- **本人标记（补缺口）**：原状态只有按钮禁用与顶部笼统失败提示。现按房源 stableKey 保存本次尝试：进行中行内「◐ 正在保存标记：{选择}…」；成功行内「✓ 已保存标记：{选择}」并同时顶部确认（已排除房源默认离列，行内确认会看不见）；传输失败与 forbidden 均进错误态，行内 role=alert「⚠ 标记保存失败：{固定类别文案} 刚才选择的「{选择}」已保留在界面上，未写入。」加 44px「重试保存」按钮，原样重交保留的选择（含清除标记）。状态一律符号+中文文字，不只靠颜色/禁用。
- **刷新启动（补缺口）**：报告页刷新按钮进行中原为静默禁用，现与空态一致显示「◐ 正在启动刷新…」；传输失败与 error 状态结果统一固定文案「⚠ 刷新失败：刷新没能启动，请稍后再试。可再点刷新按钮重试。」，forbidden 标「⚠ 刷新失败：…」；空态错误时按钮改「重新刷新」。L1 持久状态（○ 未在同步 / ◐ 同步进行中 / ✓ 同步成功 / ⚠ 同步失败 · 可重试、轮询服务端、无假定时器）原样核对通过。
- **脱敏与不变约束**：错误文案全部固定中文类别，不渲染原始 error/JSON/路径（L0.5 不变）；纯客户端改动，不改公式、口径、阈值、数据、schema/migration、权限门、同步状态机与页面结构。验证：`bun validate-l2-mutation-states.mjs` 静态锁定 mutation 清单、三态文案、失败保留与重试接线，8 项变异全翻红；未触发真实刷新/研究，未对真实数据做任何 mutation。

## L2.4 六类状态独立设计（space-2，2026-12-10 新增）
- **审计表面**（以代码为准，验证器锁定锚点）：报告头（summary/数据日期/新鲜度/口径）、同步状态、当前筛选首选 hero、筛选与贷款假设＋利率来源、在售短名单、待成交/未确认降级分区、判断依据（环境/学校/状态/要确认、分项分、来源与缺失项、看房清单）、本人标记、对比选择条与九列对比、全页壳。唯一读取 `getReport`，客户端写只有 `refreshReport`/`setListingDecision`。已合规处只核对锁定：L1 同步状态机、L2.1 缺失项/公式、L2.3 mutation 三态、HH1.5 stale 徽章。
- **六类符号＋文字**（不共用通用提示、不只靠颜色）：◐ 加载中（点名正在加载房源短名单/降级房源/利率/同步状态，完成前不显示空态，分支顺序在错误/空态之前）；○ 暂无数据·无符合项（无报告明示「读取成功…不是读取失败」；筛选无符合项报报告真实套数并给清除筛选——同时显示已排除；降级分区为空也明示而非静默消失；对比只选 1 套明示还差 1 套）；⊘ 无权限（非 owner 两壳均有只读横幅、刷新与标记控件不渲染、本人标记服务端裁剪不泄露；竞态 forbidden 回应为 ⊘ 而非笼统失败——L2.3 验证器对应两项检查随契约维护）；◑ 部分数据（房源缺字段时点名缺失与无法确认的判断、利率/学校/报告日期缺失、清单未核实、对比「—」，缺失永不当 0）；✕ 读取失败（无数据壳点名失败内容＋只读重试；已有数据时失败重读保留旧数据并以横幅明示报告日期＋「重新读取」，重试只是既有 refetch，绝不触发刷新 mutation）；⚠ stale（仅既有严格超过 7 天口径，服务端 payload 判定、客户端不重算，徽章旁即真实日期；状态核验时间与最后成功同步无既定阈值，明示只显示真实时间、不宣称 stale；running 2 小时映射为既有契约）。
- **不变约束**：纯呈现层——不改数据口径、排名/月成本公式、权限语义、同步状态机、schema/migration，无新数据源、无加法 payload 字段（既有 `viewerIsOwner`/freshness/typed forbidden 已足够区分）。控件最小 44px（壳按钮与刷新按钮补齐）。验证：`bun validate-l2-state-designs.mjs`（表面清单＋六类文案/接线，8 项真实变异全翻红）；未触发真实刷新/研究，未对真实数据做任何 mutation；加载/错误/无权限/无报告壳未实机探针（需伪造网络或非 owner 会话），以源码接线＋变异锁定。
