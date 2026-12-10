// L2.1 provenance validation — 陪伴复利 (space-13).
// 「结论旁能查看来源、公式/假设和缺失项；推断值与原始值使用不同标签。」
//
// Static cross-lock only: the Chinese disclosures in client/src/App.tsx
// are checked against the production constants, formulas, thresholds
// and state branches in server/src/actions.ts, server/src/schema.ts
// and client/src/saveOutcome.ts. No database is opened, no action is
// invoked, and no real family/personal data appears here. Mutation
// controls change one production rule or one disclosure claim in an
// in-memory copy and must flip the corresponding check to FAIL.
// Run: bun validate-l2-provenance.mjs
import { readFileSync} from "node:fs";
import { join} from "node:path";
import { fileURLToPath} from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const real = {
app: readFileSync(join(root, "client/src/App.tsx"), "utf8"),
actions: readFileSync(join(root, "server/src/actions.ts"), "utf8"),
schema: readFileSync(join(root, "server/src/schema.ts"), "utf8"),
saveOutcome: readFileSync(join(root, "client/src/saveOutcome.ts"), "utf8"),
dataPlan: readFileSync(join(root, "DATA-PLAN.md"), "utf8"),
};

const flat = (s) => s.replace(/\s+/g, "");
const has = (s,...parts) => parts.every((p) => flat(s).includes(flat(p)));
const hasFlat = (s,...parts) => parts.every((p) => flat(s).includes(flat(p)));
const count = (s, re) => (s.match(re)?? []).length;

function runChecks({ app, actions, schema, saveOutcome, dataPlan}) {
const provStart = app.indexOf("/* ---------------- L2.1 provenance disclosure");
const provEnd = app.indexOf("/* ---------------- accumulation chart", provStart);
const provenance = provStart >= 0 && provEnd > provStart? app.slice(provStart, provEnd): "";
const formStart = app.indexOf('<ProvenanceNote id="record-form"');
const formEnd = app.indexOf("</ProvenanceNote>", formStart);
const formNote = formStart >= 0 && formEnd > formStart? app.slice(formStart, formEnd): "";
const presetBlock = schema.match(/export const PRESET_TYPES = \[([\s\S]*?)\] as const/)?.[1]?? "";
const presets = [...presetBlock.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
const foldStart = app.indexOf("function FoldSection");
const fold = foldStart >= 0? app.slice(foldStart, app.indexOf("/* ---------------- recent records", foldStart)): "";

return {
"inventory: 7 surfaces each have an adjacent provenance note":
has(
app,
'<AccessProvenance state="loading" />',
'<AccessProvenance state="error" />',
'<AccessProvenance state="forbidden" />',
"<OverviewProvenance data={dashboard.data} />",
'<ProvenanceNote id="record-form"',
"provenance={<WeeklyProvenance data={dashboard.data} />}",
"provenance={<CalendarProvenance data={dashboard.data} month={calendarMonth} />}",
"<RecentProvenance data={data} />",
"provenance={<TypeProvenance data={dashboard.data} />}",
) &&
count(app, /provenance=\{</g) === 3 &&
flat(fold).indexOf("{provenance}") > -1 &&
flat(fold).indexOf("{provenance}") < flat(fold).indexOf("{open?<div"),
"disclosure: real button, aria-expanded/controls, words for open and closed":
has(
provenance,
'type="button"',
"aria-expanded={open}",
"aria-controls={panelId}",
"来源、公式与缺失项",
'open? "− 收起": "+ 展开"',
) &&!/<details\b|<summary\b/.test(app),
"labels: raw/derived/inferred/planned/self-set are text labels, absence is explicit":
has(app, "【原始记录】", "【派生值】", "【推断值】", "【计划值】", "【自设值】") &&
count(app, /没有【推断值】/g) >= 6 &&
hasFlat(app, "未来日期行也只是被排除的已存行，不是计划", "预置名称是应用预置，不冒充自设"),
"access: pending/internal/strict-owner branches match production":
has(actions, "return ctx.viewer?.isOwner === true;", 'failure: "internal"', "forbidden: true") &&
has(app, "dashboard.isPending", 'dashboard.data.failure === "internal"', "dashboard.data.forbidden") &&
hasFlat(
provenance,
"只要这次查询仍是 pending，就显示读取中",
"failure = internal",
"ctx.viewer.isOwner 是否严格等于 true",
"不是账本真的为零",
"具体原因未记录/无法确认",
),
"overview: source, Los Angeles window and aggregate formulas cross-locked":
has(
actions,
'const TZ = "America/Los_Angeles";',
"const rows = allRows.filter((r) => r.date <= today);",
"const futureRecordCount = allRows.length - rows.length;",
"if (r.minutes === null) unknownMinutesCount += 1;",
"else totalKnownMinutes += r.minutes;",
"if (r.date.slice(0, 7) === thisMonth) thisMonthCount += 1;",
"const lastRow = rows[rows.length - 1];",
"totalCount: rows.length",
) &&
hasFlat(
provenance,
"family_activities 表的全部已存行",
"只取活动日期 ≤ {data.today}",
"America/Los_Angeles",
"累计次数 = 已计入行数",
"累计已知时长 = 非空 minutes 之和",
"日期前 7 位等于 {data.thisMonth}",
"未来条数 = 全部行数 − 已计入行数",
"不读外部日历或外部账户",
),
"overview: status thresholds and duration display are exact":
has(app, "dashboard.data.totalCount === 0", "dashboard.data.thisMonthCount === 0") &&
has(app, "if (total < 60)", "Math.floor(total / 60)", "const rest = total % 60;") &&
hasFlat(
provenance,
"累计为 0 时显示空账本",
"累计大于 0 且本月为 0",
"只由「本月至少 1 条」触发",
"floor（总分钟 / 60）小时加余数分钟",
"不四舍五入",
"没有比率或分数",
),
"weekly server: Monday weeks, 7-day steps, running cumulative":
has(
actions,
"const sinceMonday = (dow + 6) % 7;",
"for (let w = firstWeek; w <= endWeek; w = shiftDay(w, 7))",
"const n = byWeek.get(w)?? 0;",
"cumulative += n;",
"series.push({ weekStart: w, newCount: n, cumulative});",
) &&
hasFlat(
provenance,
"周一到周日为一周",
"newCount = 该周行数",
"逐周加 7 天",
"实际止于当前周",
"零新增只表示没有已存记录",
),
"weekly client: last up to 4 points, chart scale, rounding and +N":
has(
app,
".slice(-4)",
"Math.min(4, data.series.length)",
"Math.max(1,...series.map((p) => p.cumulative))",
"Math.round(maxY / 2)",
"p.newCount > 0",
) &&
hasFlat(
provenance,
"最后最多 4 个周点的 newCount 之和",
"不足 4 周时不补造更早的周",
"max（1，最大累计值）",
"只有中间网格数可能四舍五入",
"直线连接周点，不代表周内逐日数据",
),
"calendar: grouped exact dates, Monday-first, bounds and blank days":
has(
actions,
"const month = r.date.slice(0, 7);",
"days.set(r.date, (days.get(r.date)?? 0) + 1);",
) &&
has(
app,
"(new Date(yy, mm - 1, 1).getDay() + 6) % 7",
"blankDays: daysInMonth - recordedDays",
"firstDataMonth < data.thisMonth? firstDataMonth: data.thisMonth",
"lastDataMonth > data.thisMonth? lastDataMonth: data.thisMonth",
"onMonthChange={setCalendarPickedMonth}",
) &&
hasFlat(
provenance,
"活动日期恰好等于该日的已计入行数",
"（月初星期序号 + 6）mod 7",
"当前查看 {month}",
"留空包括尚未到达的日期",
"不等于没有陪伴",
),
"recent: id-descending 30-row payload, default 5, omitted count":
has(actions, ".sort((a, b) => b.id - a.id)", ".slice(0, 30)") &&
has(
app,
"rows.slice(0, 5)",
"const allStored = data.totalCount + data.futureRecordCount;",
"const omitted = Math.max(0, allStored - rows.length);",
) &&
hasFlat(
provenance,
"按 id 降序取最多 30 条",
"不按活动日期排序",
"默认显示返回结果的前 5 条",
"只展开本次返回的最多 30 条",
"{omitted} 条未包含在本次 payload",
),
"recent: raw fields, known sources, delete status and unrecorded fields":
has(
actions,
"source: knownSource(r.source)",
"eq(schema.familyActivities.id, args.id)",
"value === schema.SOURCE_MANUAL || value === schema.SOURCE_CHAT? value: null",
) &&
has(schema, 'SOURCE_MANUAL: ActivitySource = "手动"', 'SOURCE_CHAT: ActivitySource = "聊天记录"') &&
hasFlat(
provenance,
"保存时的类型名快照",
"服务端先把空值或其它存档值归一为 null",
"source 为 null 的条数",
"删除需两次点击确认",
"payload 不含录入时刻和请求键",
"未记录/无法确认",
),
"types: 7 schema presets, seed marker, exact duplicate and snapshot rules":
presets.length === 7 &&
flat(provenance).includes(flat(presets.join("、"))) &&
has(
actions,
'eq(schema.ledgerMeta.key, "types_seeded")',
"ON CONFLICT DO NOTHING",
"WHERE NOT EXISTS (SELECT 1 FROM activity_types WHERE name = ${args.name})",
"name: z.string().trim().min(1).max(20)",
".orderBy(asc(schema.activityTypes.id))",
) &&
hasFlat(
provenance,
"尝试写入 7 个预置类型",
"标记存在后不再自动补回",
"长度须为 1 到 20",
"已存活动保留保存时的类型名快照",
"旧数据同名行会保留，不静默合并",
),
"form limits: date/type/minutes/note/request-key constants cross-locked":
count(actions, /typeName: z\.string\(\)\.trim\(\)\.min\(1\)\.max\(20\)/g) === 2 &&
count(actions, /minutes: z\.number\(\)\.int\(\)\.min\(1\)\.max\(1440\)\.nullable\(\)/g) === 2 &&
count(actions, /note: z\.string\(\)\.trim\(\)\.max\(80\)\.nullable\(\)/g) === 2 &&
count(actions, /requestKey: z\.string\(\)\.min\(8\)\.max\(64\)/g) === 2 &&
has(actions, "if (!isRealDateKey(args.date))", "if (args.date > todayKey())") &&
hasFlat(
formNote,
"长度 1 到 20",
"1 到 1440 的整数分钟",
"长度最多 80",
"请求键长度 8 到 64",
"真实日历日期且不晚于今天",
"留空存为 null（未知）",
),
"form defaults/source: today, first type fallback, server-stamped provenance":
has(
app,
"useState(data.today)",
"pickedType && typeNames.includes(pickedType)? pickedType: (typeNames[0]?? \"\")",
) &&
has(actions, "schema.SOURCE_MANUAL", "schema.SOURCE_CHAT") &&
hasFlat(
formNote,
"日期默认服务端按 America/Los_Angeles",
"默认按 id 升序的第一行名称",
"来源由服务端固定写成「手动」",
"表单不能自报来源",
"固定写成「聊天记录」",
),
"save states: duplicate/conflict/deleted/future/forbidden/invalid/internal/network":
has(
saveOutcome,
'"duplicate"',
'"conflict"',
'"deleted"',
'"future"',
'"forbidden"',
'"invalid"',
'"internal"',
'"networkError"',
"draftMatchesSnapshot",
) &&
has(actions, "payloadMatches(ledger.payload, incoming)", 'ledger.state === "deleted"') &&
hasFlat(
formNote,
"行仍存在是重复提交",
"指纹不同是冲突",
"是已删除拒绝",
"未来日期、无权、非真实日期、内部失败和网络失败",
"当前草稿仍与提交快照逐字段相同",
"具体原因未记录/无法确认",
),
"dynamic missing: payload/draft expressions drive every current-missing sentence":
has(
app,
"data.unknownMinutesCount > 0",
"data.futureRecordCount > 0",
"data.series.filter((p) => p.newCount === 0).length",
"stats.blankDays",
"rows.filter((r) => r.source === null).length",
"rows.filter((r) => r.note === null).length",
"data.types.length - new Set(data.types.map((t) => t.name)).size",
'minutesText.trim() === ""? "时长留空（未知）"',
'note.trim() === ""? "备注留空"',
),
"empty/partial branches: empty ledger/series/recent/types and partial data stay covered":
has(
app,
"账本还是空的",
"当前没有已计入记录，所以序列为空",
"rows.length === 0",
"types.length === 0",
"data.unknownMinutesCount > 0",
"data.futureRecordCount > 0",
"类型列表是空的",
),
"status not color alone: labels, symbols, numbers and explicit words":
has(app, "● ×{cell.count}", ">今天</span>", '{msg.ok? "✓ ": "⚠ "}', "aria-expanded={open}") &&
hasFlat(app, "状态不只靠颜色", "成功用 ✓ 加文字、失败用 ⚠", "各有固定文字，不只靠颜色"),
"no external or inferred data channel in production actions":
!/\bfetch\s*\(|ctx\.tool|ctx\.inference|spawnTask/.test(actions) &&
hasFlat(dataPlan, "不读外部日历、外部账户或公开网络数据", "没有【推断值】或【计划值】"),
"presentation only: provenance components contain no API or mutation call":
provenance.length > 0 &&
formNote.length > 0 &&
!/\bapi\.|useMutation|\.mutate\s*\(|invalidateQueries/.test(`${provenance}\n${formNote}`),
"DATA-PLAN: 7 surfaces, source, windows, labels and no-mutation scope recorded":
hasFlat(
dataPlan,
"L2.1 来源、公式与缺失项",
"7 个用户可见表面",
"family_activities",
"activity_types",
"America/Los_Angeles",
"最多 30 条、界面默认 5 条",
"不触发 mutation",
"validate-l2-provenance.mjs",
),
};
}

let passed = 0;
let failures = 0;
function check(name, ok, note = "") {
if (ok) passed++;
else failures++;
console.log(`${ok? "PASS": "FAIL"}: ${name}${note? ` (${note})`: ""}`);
}

const base = runChecks(real);
console.log(
`audit counts: surfaces=7 provenance-note sites=${count(real.app, /<ProvenanceNote\b/g)} ` +
`fold provenance props=${count(real.app, /provenance=\{</g)} labels raw=${count(real.app, /【原始记录】/g)} ` +
`derived=${count(real.app, /【派生值】/g)} inferred=${count(real.app, /【推断值】/g)} ` +
`planned=${count(real.app, /【计划值】/g)} self-set=${count(real.app, /【自设值】/g)}`,
);
for (const [name, ok] of Object.entries(base)) check(name, ok);

const mutations = [
["inventory: 7 surfaces each have an adjacent provenance note",
{ app: real.app.replace("<OverviewProvenance data={dashboard.data} />", "")}],
["disclosure: real button, aria-expanded/controls, words for open and closed",
{ app: real.app.replace("aria-expanded={open}", "data-open={open}")}],
["labels: raw/derived/inferred/planned/self-set are text labels, absence is explicit",
{ app: real.app.replaceAll("【推断值】", "推断值")}],
["access: pending/internal/strict-owner branches match production",
{ actions: real.actions.replace("ctx.viewer?.isOwner === true", "ctx.viewer?.isOwner!== false")}],
["overview: source, Los Angeles window and aggregate formulas cross-locked",
{ actions: real.actions.replace("r.date <= today", "r.date < today")}],
["overview: status thresholds and duration display are exact",
{ app: real.app.replace("本月至少 1 条", "本月至少 2 条")}],
["weekly server: Monday weeks, 7-day steps, running cumulative",
{ actions: real.actions.replace("shiftDay(w, 7)", "shiftDay(w, 6)")}],
["weekly client: last up to 4 points, chart scale, rounding and +N",
{ app: real.app.replace(".slice(-4)", ".slice(-5)")}],
["calendar: grouped exact dates, Monday-first, bounds and blank days",
{ app: real.app.replace("getDay() + 6) % 7", "getDay() + 5) % 7")}],
["recent: id-descending 30-row payload, default 5, omitted count",
{ actions: real.actions.replace(".slice(0, 30)", ".slice(0, 20)")}],
["recent: raw fields, known sources, delete status and unrecorded fields",
{ app: real.app.replace("payload 不含录入时刻和请求键", "payload 含录入时刻和请求键")}],
["types: 7 schema presets, seed marker, exact duplicate and snapshot rules",
{ schema: real.schema.replace('"陪玩"', '"玩耍"')}],
["form limits: date/type/minutes/note/request-key constants cross-locked",
{ actions: real.actions.replaceAll(".max(1440)", ".max(720)")}],
["form defaults/source: today, first type fallback, server-stamped provenance",
{ app: real.app.replace("表单不能自报来源", "表单可以自报来源")}],
["save states: duplicate/conflict/deleted/future/forbidden/invalid/internal/network",
{ saveOutcome: real.saveOutcome.replaceAll('"networkError"', '"transportError"')}],
["dynamic missing: payload/draft expressions drive every current-missing sentence",
{ app: real.app.replace("stats.blankDays", "stats.recordedDays")}],
["presentation only: provenance components contain no API or mutation call",
{ app: real.app.replace("function OverviewProvenance", "const provenanceMutation = () => api.deleteActivity({ id: 1});\nfunction OverviewProvenance")}],
["DATA-PLAN: 7 surfaces, source, windows, labels and no-mutation scope recorded",
{ dataPlan: real.dataPlan.replace("7 个用户可见表面", "6 个用户可见表面")}],
];

for (const [name, patch] of mutations) {
const mutated = {...real,...patch};
const changed = Object.entries(patch).some(([k, v]) => v!== real[k]);
check(`mutation flips: ${name}`, changed && base[name] === true && runChecks(mutated)[name] === false);
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0? 0: 1);
