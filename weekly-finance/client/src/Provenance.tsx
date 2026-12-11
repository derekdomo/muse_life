// L2.1 来源、公式与缺失项（呈现层）：每个结论表面紧邻一份可展开说明。
// 文字只陈述生产代码实际执行的口径；payload 未记录者写「未记录/无法确认」。
// 本文件不计算任何财务数值，不改变公式、阈值、数据或状态机。
type Entry = { title: string; source: string; formula: string; labels: string; missing: string};
const R = "【原始值/原始记录】", D = "【派生值】", I = "【推断值】", P = "【计划值】", S = "【自设值】";
const ROUND = "金额多为整美元、百分比 1 位小数（Intl 格式化，仅显示取整）";
export const PROVENANCE: Record<string, Entry> = {
alerts:{title:"提醒",source:"已保存 dashboard payload（Firance 月度快照＋Plaid 同步余额/持仓）与本机今天日期。",formula:"快照距今 >7 天、银行余额月份早于来源月份、上一完整月缺失、单只持仓占比 >25%、现金覆盖变化绝对值 ≥0.5 个月、或负债变化绝对值 ≥1000 且 ≥5% 时各出一条；方向用 ▲▼ 与文字。"+ROUND+"。",labels:`日期/余额 ${R}；判定与差额 ${D}。`,missing:"无提醒时整块不显示，无法由此确认各源齐备；缺日期/覆盖/持仓的项不判定、不补 0。"},
distribution:{title:"资产 / 支出分布",source:"payload live 余额（Plaid 同步读取或沿用月度快照）与最新月快照支出。",formula:"条长＝|该项|÷同组最大 |值|（2%–100%）；折叠摘要占比分母＝|投资|+|存款|+|贷款|，现金占比同分母。存款/贷款缺失时不画该行且不输出结构占比，不按 0 或 0%。"+ROUND+"。",labels:`余额/固定支出 ${R}；可动用现金、占比与条长 ${D}；灵活支出可能为记录或估算，见月度记录。`,missing:"灵活支出为空时不画该行并注明待核对；逐账户余额日期见账户明细。"},
trends:{title:"走势（净值长期分布 / 每月结余）",source:"所选范围（6月/12月/今年/全部）内的 Firance 月度快照 months。",formula:"净值＝各月 total；月结余＝收入 − 总支出，总支出为空时结余为空（断点）；纵轴万美元。异常月保留记录、支出断点、不进 FIRE 年支出。",labels:`月度快照 ${R}；结余 ${D}；估算灵活支出月份的支出/结余含 ${I}（逐月见月度记录）。`,missing:"缺月不插值；收入/支出依据未提供月份仍按 payload 值绘图，依据状态见月度记录。"},
monthly:{title:"月度记录",source:"Firance 月度快照（同月取最新一份，替代份数已注明）及服务端完整性/依据标记。",formula:"总额、收入、固定/灵活/总支出、投入、投资收益均取 payload；投资收益＝投资余额变化 − 外部净投入（现金投入＋非银行直接投入），任一端/流未核实则待核对；灵活支出分已记录/估算/待核对，估算为现金流反推（核对式随月显示）。2026-09 前未核实历史按所有者裁定视为正确展示。"+ROUND+"。",labels:`快照条目 ${R}；总额/收益/完整性 ${D}；反推灵活支出 ${I}。`,missing:"依据未提供、日期未知/无效、冲突均逐月文字注明；未记录的原始单据无法确认。"},
investPerf:{title:"投资收益核对",source:"月度快照投资账户双端余额与各区间投入记录，期间见卡头。",formula:"全期间收益＝期末投资余额 − 期初投资余额 − 外部净投入；任一区间未核实则不累计、不跨缺口补 0。持仓明细不替代账户余额。",labels:`余额/投入 ${R}；收益 ${D}。`,missing:"净投入未知或待核对原因随卡显示；税费是否含入未记录/无法确认。"},
whatif:{title:"目标情景试算",source:"当前可动用现金、投资余额、近 3 个有效完整月平均支出与页面输入；不保存。",formula:"覆盖＝现金÷月支出；应急/首付月数＝缺口÷月投入向上取整（首付从 0 起）；FIRE 年数＝缺口÷(月投入×12) 向上取整到整年。预填应急目标为平均月支出 6 倍、月投入为年投入÷12；线性、不含投资回报，三目标不分配同一投入。输入按整元预填，负数/空值视为未填。",labels:`当前余额 ${R}；预填 ${D}；改后输入与目标 ${S}/${P}；年限/日期 ${I}。`,missing:"现金缺失、投入为 0/未填或目标未填时对应项无法估算；首付已积累独立口径未记录。"},
fireAssumptions:{title:"FIRE 假设情景",source:"payload FIRE 缺口与年投入，及页面系数（不保存）。",formula:"中性系数默认 1.00、保守 0.80；假设年投入＝年投入×系数（按分取整），年限＝缺口÷假设年投入向上取整，日期按年数×12 个月；线性不含回报。",labels:`缺口/年投入 ${D}；系数 ${S}；年限 ${I}。`,missing:"完整月不足、系数清空或投入为 0 时不编造年限。"},
fire:{title:"FIRE 进度与历史轨迹",source:"近 12 个完整有效月（支出/收入/投入依据齐备且无异常）与当前投资余额。",formula:"年支出＝月均 max(0,固定+灵活)×12；目标＝年支出÷0.04（4% 规则）；进度＝投资本金÷目标（环形封顶 100%，文字为原值）；缺口＝max(0,目标−本金)；年投入＝月均投入×12；年限＝缺口÷年投入向上取整，线性不含回报。历史轨迹逐月用此前至多 12 月总支出均值×12×25 为目标（与主口径完整性筛选不同）。「月支出每降 $1k 目标约减 $300k」为 1000×12÷0.04。",labels:`月度/余额 ${R}；目标/进度/缺口 ${D}；年限 ${I}；4% 规则为假设。`,missing:"无完整有效月时不估算；轨迹任一先行完整月缺总支出时该点不输出，不按 0。"},
conclusion:{title:"总资产结论卡",source:"新架构 arch 账户行（Plaid 层拉取时刻＋快照层，混合余额日期）优先；无 arch 时旧同步 payload。变化较上次成功快照。",formula:"旧口径净值＝投资＋存款（账户类 ≥0 合计）−贷款（账户类 <0 绝对值）；变化％＝差额÷|上次净值|；月差＝最新月 total − 上月 total。arch 总额取服务端已发布值，缺失账户未计入（部分合计）。"+ROUND+"。",labels:`账户余额 ${R}；总额/变化 ${D}。`,missing:"无可比快照、arch 缺失/部分覆盖、日期未留存均文字注明；arch 上游逐账户取数细节 payload 未记录。"},
caliber:{title:"口径与来源说明",source:"同一 dashboard payload 的 arch 覆盖、储蓄率与应急金说明原文。",formula:"本块只复述结论卡口径，不另算数值；储蓄率＝(当月收入−总支出)÷收入（收入>0 且支出非空）。",labels:`复述项 ${D}。`,missing:"缺失项指向总资产账户明细；未随 payload 提供的逐源成功时刻无法确认。"},
cash:{title:"可动用现金账户范围",source:"最新快照账户行＋服务端现金分类/陈旧/未核实/冲突标记；本页排除仅试算不保存。",formula:"仅 type=account 且 availableCash 的账户；默认取服务端金额，试算为选中账户求和。陈旧、未核实或元数据冲突账户在范围内时不输出覆盖。",labels:`余额 ${R}；分类/合计 ${D}；本页排除选择 ${S}。`,missing:"无现金账户、金额缺失或阻断原因随面板显示；分类依据原文未随 payload 记录。"},
holdings:{title:"持仓",source:"Plaid 持仓同步摘要（同 ticker 合并）；持仓无逐源日期证据，数据日期为总快照 asOf。",formula:"占比＝市值÷全部有效非现金持仓市值（固定分母，搜索/截断不重算）；前三集中度＝前三市值和÷分母；保存上限 500 只；现金单列、待核对不入分母。"+ROUND+"。",labels:`市值/机构 ${R}；合并/占比/集中度 ${D}。`,missing:"旧缓存仅 Top 10、长尾未保存；价格日期逐只未记录/无法确认。"},
archAccounts:{title:"总资产账户明细（新架构）",source:"arch 已发布行：Plaid 同步层或快照层，及拉取时刻。",formula:"逐行原样显示金额、层与余额日期；缺失行未计入总额；日期非法单独标注。客户端不重算总额。",labels:`行金额/日期 ${R}；覆盖计数 ${D}。`,missing:"缺失、日期未知/无效逐行注明；上游账户清单完整性无法从 payload 独立确认。"},
accounts:{title:"账户明细",source:"最新 Firance 快照条目融合可匹配 Plaid 余额（同步读取/月度快照逐行标注）。",formula:"按机构名规则分组（名称推断仅供分组）；账户类负值标负债；金额 2 位小数原样显示，不在此重算合计。",labels:`余额 ${R}；机构分组/负债判定 ${D}。`,missing:"未匹配 Plaid 的沿用快照；逐行余额日期不在本块，见月度记录/来源台账。"},
netWorthSeries:{title:"净值日序列",source:"月度快照 total ＋ arch 日净值序列；范围 6月/12月/今年/全部以末点回推。",formula:"日序列首日为接缝，此前只取月度点（同日月度点被日点替代接续）；不插值补日。纵轴万美元。",labels:`月/日总额 ${D}（源自账户 ${R}）。`,missing:"无日序列时仅月度；缺日不补；混合余额日期口径见结论卡。"},
dailyStrip:{title:"日花销摘要",source:"arch 日花销已发布 days，覆盖窗见标题。",formula:"最近 7 个已记录日（非自然日保证）的 posted 合计；pending 不入合计。"+ROUND+"。",labels:`逐日 posted ${D}（源自 Plaid 交易 ${R}）；合计 ${D}。`,missing:"无 arch 日花销时整块不显示；部分覆盖日仍计入，见日历标注。"},
calendar:{title:"日历（花销 / 入账 / 投资收益·损失）",source:"arch 日花销/日入账/日投资已发布数据与月度快照；覆盖窗见标题。",formula:"花销＝当日 posted（pending 单列）；入账＝外部流入（收入＋退款，排除转移与贷款流）；投资＝当日投资价值变化 − 当日净投入，日粒度自 2026-10-24，此前仅月度不摊分。月小计＝已记录日求和，日均＝小计÷已记录天数，最高单日取最大已记录日。无数据日不按 0。",labels:`交易/余额 ${R}；逐日与月汇总 ${D}。`,missing:"部分覆盖、未分类笔数、无数据/未来日均文字标注；逐笔交易不在 payload，无法确认单笔构成。"},
summaryCards:{title:"顶部摘要三卡",source:"payload 净值/上次快照、现金覆盖、当月快照与近 3 个有效完整月。",formula:"净资产变化＝当前−上次成功快照，％＝差额÷|上次|；平均月支出＝最近 3 个支出有依据、无异常且灵活支出非空月的 max(0,固定+灵活) 均值；覆盖＝max(0,可动用现金)÷平均月支出；当月进度＝当月总支出÷平均月支出。不足 3 月或均值≤0 不输出。",labels:`余额/快照 ${R}；三卡 ${D}；本页试算排除为 ${S}。`,missing:"无可比快照、上次覆盖未提供、缺月数与阻断原因逐卡注明。"},
freshness:{title:"数据新鲜度",source:"服务端 overviewUpgrade.freshness：持仓价格日期范围、交易集生成时刻、vol_panel asof，各凭自身证据。",formula:"任一字段缺失即标「新鲜度未核实」（○＋文字）；不把拉取时刻当价格日期。",labels:`日期/时刻 ${R}；核实判定 ${D}。`,missing:"未收录项逐项注明；Plaid 实际延迟天数未记录。"},
dual:{title:"双净值",source:"payload live.investment 与 live.netWorth（Plaid 融合余额）。",formula:"可投资净值＝投资账户余额和（含 401k/HSA，不含存款与自住房）；总净值＝投资＋存款−贷款；差额拆为银行存款＋自住房估值（如单独记录）−负债。",labels:`余额 ${R}；双净值/差额 ${D}；自住房估值来源与估值日未记录/无法确认。`,missing:"不可用时显示暂无可比数据，不补 0。"},
actionBar:{title:"行动条",source:"服务端由交易集、期权、复核队列与财报事实生成的事实项。",formula:"至多 5 项；财报锁窗口 14 天、洗售提示窗口 30 天等阈值在服务端执行，客户端原样渲染不重算。符号＋文字。",labels:`底层记录 ${R}；入选/排序 ${D}。`,missing:"无项时不显示；未收录财报日不编造。完整排序规则 payload 未记录。"},
returns:{title:"回报口径（TWR / MWR / 三因子）",source:"交易集 daily（日期/市值/外部流）、已平仓与持仓、股息利息合计；区间见面板。",formula:"TWR 逐日 r=(当日市值−当日流)÷前日市值−1 后链式连乘；MWR 为 ACT/365 XIRR（二分求解，无符号变化则不可得）；三因子＝股票价差（已实现＋未实现）＋期权已实现权利金（未计税费）＋股息利息，占比以区间总回报为分母，勾稽差不强行配平（|差|>0.01 注明）。",labels:`daily/交易 ${R}；TWR/MWR/因子 ${D}。`,missing:"区间不足 2 点、前值≤0 或成分缺失时暂无可比；税费口径除权利金注明外未记录。"},
metrics:{title:"本月关键指标",source:"最新月快照与 live 余额、现金覆盖计算。",formula:"储蓄率＝(收入−总支出)÷收入（收入>0 且支出非空，否则 —）；应急金覆盖＝max(0,可动用现金)÷近 3 个有效完整月平均支出；贷款缺失显示 — 与部分数据，不按 0。紧凑金额 1 位小数，悬停/标题为整美元。",labels:`收入/固定支出/余额 ${R}；储蓄率/覆盖/现金 ${D}；估算灵活支出含 ${I}。`,missing:"支出待核对、覆盖阻断原因随指标注明；收入依据状态见月度记录。"},
fireTeaser:{title:"FIRE 进度摘要",source:"payload FIRE（近 12 个完整有效月＋投资本金）。",formula:"进度＝本金÷(年支出÷0.04)；年限＝缺口÷年投入向上取整，线性不含回报。详见 FIRE 面板说明。",labels:`进度/缺口 ${D}；年限 ${I}。`,missing:"完整月为 0 时不估算。"},
archDemo:{title:"合成预览 · 花销演示",source:"客户端写死的合成账本与所选场景/截至日，非生产、无真实交易。",formula:"按演示模型汇总已发生/待入账/基线中位数与异常判定；具体合成常量在客户端代码，未随真实 payload 变化。",labels:`全部为合成 ${I}，不是 ${R}。`,missing:"与真实覆盖无关；不得据此判断真实数据缺失。"},
recurring:{title:"订阅与周期支出",source:"已同步 Plaid 交易（落账、流出、非本人互转、非未来日），按归一化商户分组。",formula:"间隔中位数判周期：周 6–8 天/月 27–33 天/季 85–95 天/年 360–370 天；证据周月季 ≥3 笔、年 ≥2 笔；年化＝最近金额×52/12/4/1；涨跌＝最近−上一笔；下次日＝最近日＋中位间隔。金额 2 位小数。",labels:`交易 ${R}；周期/年化 ${D}；下次扣费日 ${I}。`,missing:"证据不足或不规律商户不列出；交易窗口起止未随本面板 payload 记录。"},
forecast:{title:"未来现金流预测",source:"已识别周期收支（同周期支出规则；收入排除退款商户）与当前存款 live.deposits。",formula:"未来 90 天（可看 30/60/90）逐日：各周期项自下次预计日起按中位间隔步进、金额取最近一笔，余额自存款累加；低点＝可见窗最小预计余额。未计临时收支与金额变动。",labels:`起点存款 ${R}；周期项 ${D}；逐日余额/低点 ${I}。`,missing:"预测字段未取得时按部分数据注明且不猜原因；未识别周期项无法确认。"},
txReview:{title:"交易待复核队列",source:"日花销同步的交易行（仅 spend）与所有者分类规则；规则只改本看板展示分类。",formula:"无分类、低可信分类（OTHER/GENERAL_MERCHANDISE/GENERAL_SERVICES/MISC/MISCELLANEOUS/UNKNOWN）或金额异常入队；异常只看同商户最近一笔：历史 ≥3 笔且金额 > max(历史中位数×3, 历史 95 分位最近秩)，且分类本身可信。",labels:`交易行 ${R}；标记 ${D}；分类规则 ${S}。`,missing:"商户名缺失时无异常分组/规则匹配；队列未取得时按部分数据注明且不按 0 笔。"},
refreshObs:{title:"刷新观测",source:"服务端 refresh_observations 只读记录（短码，无财务值）。",formula:"按记录原样列阶段/结果/时刻，客户端只翻译短码与相对关系，不推断未记录阶段。",labels:`观测行 ${R}；文字翻译 ${D}。`,missing:"无记录/无法读取分别注明；任务内部进度未记录。"},
refreshBand:{title:"刷新状态、月份可用性与来源台账",source:"服务端刷新状态行、已保存 payload 与 sourceLedger（缺失时客户端台账回退）。",formula:"状态 idle/running/error 以符号＋文字显示；上一完整月/当月/2026-09 起历史未核实按 months 完整性判定；银行日期只凭账户 balanceDate 并报已知 x/y，无效/未知分开；总快照时间不作逐源日期。",labels:`状态/日期 ${R}；可用性与覆盖 ${D}。`,missing:"逐源结果未知、日期未知如实标注；平台未提供的阶段无法确认。"},
appState:{title:"页面状态（空态 / 错误 / 权限）",source:"getDashboard 响应状态与访问判定。",formula:"加载、真空、损坏、刷新错误、读取失败与访客拒绝分别显示；重新读取失败保留本页旧数据并明示，不以 0 填充；本说明不触发刷新。",labels:`状态 ${R}。`,missing:"失败的原始错误细节不随 payload 提供，无法确认。"},
tradingOverview:{title:"交易总览与统计条",source:"已保存交易集（generated_at、data_start、stats、股息与回撤字段），与财务 payload 分开。",formula:"总市值、已实现、胜率、均盈/均亏、盈亏比、最佳/最差、最大回撤均取上游字段原样显示，客户端仅格式化（胜率兼容分数/百分比、盈亏比 2 位小数）；上游统计公式未记录/无法确认。",labels:`交易集字段 ${R}（上游已汇总，实质 ${D}）。`,missing:"所选口径无统计时空态；成本未知卖出不计入盈亏与胜率（页脚口径）；自营券商账户口径，不含 401k/HSA。"},
tradingEvents:{title:"重要日子",source:"交易集 events，以 generated_at 日期为今天。",formula:"取日期 ≥ 生成日的事件按日排序前 5 条。",labels:`事件 ${R}；筛选 ${D}。`,missing:"无未来事件时不显示；事件来源与更新时刻未记录。"},
tradingCalendar:{title:"每日已实现日历",source:"交易集 realized_daily（逐自然日）。",formula:"格内为当日 realized；月合计＝该月 realized 求和；底色深浅按 |当日|÷该月最大 |日|，方向另有符号/文字。",labels:`逐日 ${R}（上游汇总）；月合计 ${D}。`,missing:"无 realized_daily 时空态；无平仓日记 0；进账＝卖出回款＋股息/利息，不含转入存款。"},
tradingCum:{title:"累计已实现盈亏曲线",source:"realized_daily.cum_realized。",formula:"按日原样连线，末点为最新累计；纵轴千美元取整。客户端不重算累计。",labels:`累计字段 ${D}（上游）。`,missing:"点数不足时不绘图。"},
tradingDaily:{title:"每日已实现盈亏",source:"realized_daily.realized。",formula:"逐日柱，正负以符号与位置区分；纵轴千美元取整。",labels:`逐日 ${D}（上游汇总）。`,missing:"无数据时空态。"},
tradingEquity:{title:"总市值曲线",source:"交易集 daily（市值/盈亏/外部流）。",formula:"市值原样连线；回撤区间按 (此前峰值−当日市值)÷峰值找最大回撤段（未剔除外部流，入金/出金会影响）。",labels:`daily ${R}；回撤段 ${D}。`,missing:"快照不足不绘图；首日盈亏为空。"},
tradingRank:{title:"标的已实现排名",source:"全部口径取 by_ticker；本月口径由 closed_trades 按 generated_at 月份汇总。",formula:"按已实现盈亏降序；本月胜场＝pnl>0 笔数，胜率＝胜÷笔数；pnl 为空者不入本月汇总。",labels:`平仓 ${R}；排名/胜率 ${D}。`,missing:"成本未知交易排除于本月汇总；成本未知不计入盈亏与胜率。"},
tradingClosed:{title:"已平仓交易",source:"交易集 closed_trades。",formula:"按平仓日降序，默认前 50 笔可展开；盈亏取字段原样，成本未知为空不按 0。",labels:`记录 ${R}；盈亏为上游 ${D}。`,missing:"开仓日/成本未知逐行注明；税费口径未记录。"},
tradingPositions:{title:"当前持仓（交易集）",source:"交易集 positions，截至 generated_at。",formula:"按市值降序；数量/价/市值/成本原样，客户端不算浮盈亏合计。",labels:`持仓行 ${R}。`,missing:"成本为空时不显示成本；价格日期逐行未记录。"},
tradingOpenOptions:{title:"未平仓期权（交易集）",source:"交易集 open_options。",formula:"按到期日排序；剩余天数＝到期日 − generated_at 日期；张数负为卖出。权利金为每股均价原样。",labels:`合约 ${R}；天数 ${D}。`,missing:"市价/Greeks 不在本块，见期权页签模型口径。"},
tradingJournal:{title:"交易流水",source:"交易集 journal。",formula:"按所选类型/DCA 标记筛选，默认前 100 笔可展开；金额/数量/价原样。DCA 判定取上游 is_dca 等字段。",labels:`流水 ${R}；筛选 ${D}。`,missing:"上游分类规则未记录；缺笔无法从 payload 确认。"},
tradingIngest:{title:"交易同步状态与推送诊断",source:"服务端 trading_ingest_attempts（阶段/短码/计数，无金额与完整 URL）。",formula:"原样列最近尝试阶段与计数，客户端只翻译短码。",labels:`诊断行 ${R}。`,missing:"无记录时注明；上游失败原文未记录。"},
tradingEmpty:{title:"交易页签未取得状态",source:"getDashboard.trading 是否存在。",formula:"trading 为 null 时不展示交易数值；响应未区分未写入、损坏或旧层不可用，不冒充真空态。",labels:`状态 ${R}。`,missing:"交易集整体缺失；同步计划未记录。"},
optionsActions:{title:"期权行动条",source:"服务端 optionsTab（交易集＋现价/IV/财报事实）。",formula:"至多 5 项，含最近到期、IV−RV 门槛、14 天财报锁等事实状态；客户端不重算。",labels:`记录 ${R}；入选 ${D}。`,missing:"无项不显示；未收录事实不编造。"},
optionsOpen:{title:"未平仓期权与组合 Greeks",source:"交易集未平仓合约＋现价/IV；合约市价不可用。",formula:"模型价为 Black-Scholes（无风险利率 4%、无股息）；已捕获＝1−模型价÷卖出权利金；Delta/Theta/Vega 为模型导数，组合合计只加有现价/IV 的合约并报覆盖张数。OTM%＝(现价−行权价)÷现价×100（带符号，新区块口径）。",labels:`合约/权利金 ${R}；模型价/Greeks/已捕获 ${I}。`,missing:"缺现价/IV 不计入、不按 0；bid/ask/OI 未记录。"},
optionsCampaigns:{title:"Campaign 策略链",source:"交易集腿/平仓记录。",formula:"按标的＋类型＋到期＋行权价成链（无 campaign_id）；买回先耗最早腿（FIFO），指派取剩余腿；roll 次数人工维护。",labels:`腿记录 ${R}；成链/已实现 ${D}；roll 次数 ${S}（人工）。`,missing:"部分平仓价未收录时已实现仅已收录部分。"},
optionsAcb:{title:"接货批与有效成本（ACB）",source:"指派腿与现价。",formula:"wheel 有效成本＝行权价 − 被指派腿卖出权利金；市值＝股数×现价。非券商成本基础，税务以 1099-B 为准。",labels:`指派 ${R}；有效成本/市值 ${D}。`,missing:"结构化腿未同步或现价未收录时注明，不按 0。"},
optionsTimeline:{title:"到期与财报时间线",source:"未平仓到期日与财报日事实。",formula:"未来 90 天内到期与财报；财报前 14 天窗口带财报锁文字徽标。",labels:`日期 ${R}；窗口判定 ${D}。`,missing:"财报日未收录不编造；财报日来源逐项未记录。"},
optionsGates:{title:"IV − RV 门槛",source:"期权链反推 IV 与 20 日历史波动率 RV（服务端收录）。",formula:"差值＝IV−RV（百分点）；门槛状态由服务端判定，客户端原样显示。",labels:`IV/RV ${D}（上游）；差值/状态 ${D}。`,missing:"未收录时不判定；反推链的合约选择未记录。"},
optionsGex:{title:"GEX 面板",source:"服务端收录的 GEX 行与新鲜度。",formula:"净 GEX、Call/Put Wall、flip 原样显示；净 GEX 为 0 且无 flip 时不按正常值展示。客户端不重算。",labels:`GEX ${D}（上游模型，含 ${I} 假设）。`,missing:"未收录/过期注明；上游 GEX 公式与持仓假设未记录/无法确认。"},
optionsVol:{title:"波动率与 Edge（IV30 / RV30）",source:"期权链反推 IV30、近 20/30 交易日已实现波动率。",formula:"价差＝IV30−RV30（百分点）；样本不足不编造 IV 百分位。",labels:`波动率 ${D}；价差 ${D}。`,missing:"未收录逐项注明；年化/收益序列细节未记录。"},
optionsConcentration:{title:"集中度 · 因子口径",source:"未平仓 put 义务、接货市值与组合总值。",formula:"因子标的 NVDA/HOOD/SPCX/QQQ 合并敞口＝put 指派义务＋接货市值；上限为组合 25%，占比＝敞口÷组合总值。",labels:`合约/市值 ${R}；敞口/占比 ${D}；25% 上限 ${S}。`,missing:"现价或组合总值未收录时不算、不编造分母。"},
optionsDual:{title:"双口径记账",source:"已平仓期权、接货与未平仓模型价。",formula:"口径 A＝已实现；口径 B＝A＋接货浮盈亏＋未平仓浮动（模型价），任一成分未收录合计不显示。",labels:`平仓 ${R}；A ${D}；B 含 ${I}（模型价）。`,missing:"平仓价/现价未收录逐项注明。"},
optionsManagement:{title:"管理节点与财报窗口",source:"未平仓、模型已捕获比例、财报与 IV−RV30。",formula:"策略 v2：已捕获 50% 线与 21 天管理节点先到先复核；roll 上限 2 次（人工维护计数）。",labels:`合约 ${R}；节点状态 ${D}；50%/21天/2次 ${S}；已捕获含 ${I}。`,missing:"日期/模型输入未收录时注明。"},
optionsEmpty:{title:"期权页签未取得状态与口径",source:"getDashboard.optionsTab 是否存在。",formula:"视图为 null 时不展示期权数值且不猜未写入/损坏/旧层原因；有数据时模型价 Black-Scholes 4% 无股息等总口径见页脚与各块说明。",labels:`状态 ${R}。`,missing:"期权视图整体缺失或逐块未收录。"},
};
export function Provenance({ id, currentMissing}: { id: string; currentMissing?: string[]}) {
const e = PROVENANCE[id];
if (!e) return null;
const dyn = (currentMissing?? []).filter(Boolean);
return (
<details className="provenance-note" data-provenance={id}>
<summary aria-label={`${e.title}：来源、公式与缺失项`}>来源、公式与缺失项</summary>
<div className="provenance-note__body">
<p><strong>来源与窗口：</strong>{e.source}</p>
<p><strong>公式/阈值/假设：</strong>{e.formula}</p>
<p><strong>数值标签：</strong>{e.labels}</p>
<p><strong>缺失处理：</strong>{e.missing}</p>
<p><strong>当前缺失项：</strong>{dyn.length? dyn.join("；"): "现有 payload 未能进一步确认（未记录/无法确认），以本块文字标注为准。"}</p>
</div>
</details>
);
}
