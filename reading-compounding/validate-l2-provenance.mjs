// L2.1 provenance validator (static, synthetic only — no DB, no
// inference/OCR, no mutations of real data, no personal content).
//
// Cross-locks every 「来源、公式与缺失项」 disclosure to the
// production code it describes: for each pair, the production needle
// (formula / constant / threshold / branch) must exist in the
// production file AND the disclosure needle must exist in the UI
// file. Also covers the audited surface inventory, the text labels
// (), the
// honest-unknown wording, and mutation checks: flipping a production
// constant or deleting a disclosure in an in-memory copy must turn
// the checker red.

import { readFileSync} from "node:fs";
import { dirname, join} from "node:path";
import { fileURLToPath} from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const FILES = [
"server/src/actions.ts",
"client/src/App.tsx",
"client/src/Home.tsx",
"client/src/Books.tsx",
"client/src/Snippets.tsx",
"client/src/Cards.tsx",
"client/src/Tags.tsx",
"client/src/Reader.tsx",
"client/src/Provenance.tsx",
"client/src/lib.ts",
"client/src/epub.ts",
"client/src/dialogFocus.ts",
];
const A = "server/src/actions.ts";

// [name, prodFile, prodNeedle, uiFile, uiNeedle]
const PAIRS = [
["savor day number", A, ") / 86400000,", "client/src/Home.tsx", "floor(该日 UTC 零点毫秒 / 86400000)"],
["savor modulo pick", A, "savedSnippets[dayNumber % savedSnippets.length]", "client/src/Home.tsx", "dayNumber % 片段总数"],
["savor saved only", A, 'data.snippetRows.filter((s) => s.status === "saved")', "client/src/Home.tsx", "草稿不入选"],
["LA timezone", A, 'const TZ = "America/Los_Angeles";', "client/src/Home.tsx", "America/Los_Angeles 今日日期"],
["streak yesterday fallback", A, "const yesterday = shiftDay(today, -1);", "client/src/Home.tsx", "否则昨日有记录就从昨日数"],
["reading days set", A, "readingDays: readingDates.size,", "client/src/Home.tsx", "记录日期字符串的去重个数"],
["unknown minutes", A, "if (s.minutes == null) unknownMinutesCount += 1;", "client/src/Home.tsx", "空时长不按 0 折算"],
["minutes bounds", A, "minutes: z.number().int().min(0).max(1440)", "client/src/Home.tsx", "整数分钟（0–1440）"],
["fmt minutes floor", "client/src/lib.ts", "const h = Math.floor(minutes / 60);", "client/src/Home.tsx", "floor(分钟/60) 小时加余数分钟"],
["card total", A, "cardTotal: data.cardRows.length,", "client/src/Home.tsx", "知识卡 = 未删除知识卡行数"],
["reused distinct", A, "reusedCardCount: new Set(liveReuses.map((r) => r.cardId)).size,", "client/src/Home.tsx", "不同卡编号的个数"],
["live reuses", A, "data.reuseRows.filter((r) => liveCardIds.has(r.cardId))", "client/src/Home.tsx", "卡被删除后，它的复用记录也一并退出三列"],
["curve cap", A, "for (let i = 0; i < 3700 && cursor <= today; i += 1)", "client/src/Home.tsx", "循环上限 3700 天"],
["curve LA day", A, "const day = laDateKey(c.createdAt);", "client/src/Home.tsx", "换算到 America/Los_Angeles 日历日计数"],
["curve monotone", "client/src/Home.tsx", 'type="monotone"', "client/src/Home.tsx", "单调平滑连线"],
["recent reuses 5", A, "recentReuses: [...lib.reuses].slice(-5).reverse(),", "client/src/Home.tsx", "取最后 5 笔再倒序"],
["chapter count rows", A, "chapterCounts.set(c.bookId,", "client/src/Books.tsx", "当前 live 正文章节行数"],
["live copy gate", "client/src/Books.tsx", "const hasLiveCopy = book.chapterCount > 0;", "client/src/Books.tsx", "大于 0 即视为有已保存版本"],
["cur chapter +1", "client/src/Books.tsx", "上次读到：第 {book.curChapter + 1} 章", "client/src/Books.tsx", "存下的 0 起章节序号 + 1"],
["progress unit default", "client/src/Books.tsx", 'book.progressUnit === "chapter"', "client/src/Books.tsx", "界面按「页」显示"],
["import chunk 4", "client/src/Books.tsx", "const chunkSize = 4;", "client/src/Books.tsx", "每批 4 章"],
["import phase before save", "client/src/Books.tsx", "Math.min(i + chunkSize, parsed.chapters.length)", "client/src/Books.tsx", "不是已确认存下的章数"],
["finish contiguity", A, "if (!idxs.has(i)) complete = false;", "client/src/Books.tsx", "序号 0 到 N-1 连续无缺"],
["finish exact count", A, "staged.length) {", "client/src/Books.tsx", "与解析章数完全相等"],
["epub heading 120", "client/src/epub.ts", "text.slice(0, 120)", "client/src/Books.tsx", "首个标题的前 120 字"],
["epub title fallback", "client/src/epub.ts", "epub$/i", "client/src/Books.tsx", "的文件名"],
["sessions 20", "client/src/Books.tsx", "[...library.sessions].reverse().slice(0, 20)", "client/src/Books.tsx", "只取 20 条"],
["latest session max", "client/src/Books.tsx", "library.sessions.reduce((m, s)", "client/src/Books.tsx", "全部记录日期字符串的最大值"],
["book groups", "client/src/Books.tsx", 'status: "reading"', "client/src/Books.tsx", "三组依次显示"],
["qa history 6", "client/src/Snippets.tsx", "history: turns.slice(-6)", "client/src/Snippets.tsx", "最近 6 轮问答"],
["qa prompt 450/60", A, "回答控制在约 450 字内", "client/src/Snippets.tsx", "回答约 450 字内、建议核心不超过 60 字"],
["qa schema strings", A, "suggestedCore: z.string(),", "client/src/Snippets.tsx", "代码只校验它们是字符串"],
["qa trim", A, "answer: out.answer.trim(),", "client/src/Snippets.tsx", "超长不截断"],
["suggest tags 1-3", A, "tags: z.array(z.string()).min(1).max(3),", "client/src/Snippets.tsx", "要求 1 个问题与 1–3 个标签"],
["suggest slice 3", A, ".filter(Boolean).slice(0, 3);", "client/src/Snippets.tsx", "最多留 3 个且跳过你已有的标签"],
["ocr jpeg quality", "client/src/Snippets.tsx", "0.92,", "client/src/Snippets.tsx", "转成 JPEG 质量 0.92"],
["ocr edit flips paste", "client/src/Snippets.tsx", 'if (source === "ocr") setSource("paste")', "client/src/Snippets.tsx", "本次来源就改记为「粘贴」"],
["draft placeholder", A, 'bookTitle: args.bookTitle || "出处待确认",', "client/src/Snippets.tsx", "存为「出处待确认」占位"],
["snippet list 10", "client/src/Snippets.tsx", "saved.slice(0, 10)", "client/src/Snippets.tsx", "默认只显示 10 条"],
["version tri-state", "client/src/lib.ts", "snippet.liveGen === book.liveGen", "client/src/Snippets.tsx", "任一缺失显示无法确认"],
["chapter unknown", "client/src/lib.ts", "s.chapterLabel", "client/src/Snippets.tsx", "章节未记录显示「章节不详」"],
["card snippet 40", "client/src/Cards.tsx", "s.text.slice(0, 40)", "client/src/Cards.tsx", "只显示原文前 40 字"],
["last reuse max date", A, "if (!prev || r.date > prev) lastReuseByCard.set(r.cardId, r.date);", "client/src/Cards.tsx", "日期字符串的最大值"],
["card source snapshot", A, "`${snip.bookTitle} · ${snip.chapterLabel}`", "client/src/Cards.tsx", "出处标签是建卡时的快照"],
["tags saved only", "client/src/Tags.tsx", 's.status !== "saved"', "client/src/Tags.tsx", "已保存片段（草稿不算）"],
["tags dedupe", "client/src/Tags.tsx", "if (!entry.snippets.some((x) => x.id === s.id)) entry.snippets.push(s);", "client/src/Tags.tsx", "同一标签下只数一次"],
["tags sort", "client/src/Tags.tsx", 'a[0].localeCompare(b[0], "zh")', "client/src/Tags.tsx", "平手按中文 locale 标签名"],
["reader debounce 600", "client/src/Reader.tsx", "}, 600);", "client/src/Reader.tsx", "滚动停下 600 毫秒后"],
["reader 90px", "client/src/Reader.tsx", "if (rect.bottom > 90) {", "client/src/Reader.tsx", "视口顶部下 90 像素处为界"],
["reader offset floor", "client/src/Reader.tsx", "return acc + Math.floor(node.data.length * frac);", "client/src/Reader.tsx", "floor(当前节点字数 × 该节点已滚过比例)"],
["font default 18", "client/src/Reader.tsx", "useState(18)", "client/src/Reader.tsx", "15–24（默认 18）"],
["font min 15", "client/src/Reader.tsx", "Math.max(15, s - 1)", "client/src/Reader.tsx", "只在本阅读器内存里、不持久化"],
["font max 24", "client/src/Reader.tsx", "Math.min(24, s + 1)", "client/src/Reader.tsx", "字号是【自设值】"],
["version equal current", "client/src/Reader.tsx", "args.liveVersion === (args.pinned", "client/src/Reader.tsx", "两侧都未记录标记时代码也判相等"],
["toc fallback title", A, "title: r.title", "client/src/Reader.tsx", "目录里无章名时显示「第 N 节」"],
["selection trim", "client/src/Reader.tsx", "const text = sel.toString().trim();", "client/src/Reader.tsx", "去首尾空白后的样子"],
["selection offset", "client/src/Reader.tsx", "pre.toString().length,", "client/src/Reader.tsx", "选区起点之前的文本长度"],
["owner gate", A, "ctx.viewer?.isOwner === true", "client/src/App.tsx", "先校验当前身份是否为所有者"],
];

// Audited conclusion surfaces: one adjacent disclosure each.
const SURFACES = [
["client/src/Home.tsx", ["片刻回味", "复利总览数字", "累计知识卡曲线", "最近复用"]],
["client/src/Books.tsx", ["这本书的状态与进度", "导入进度与结果", "书单分组", "阅读记录汇总与列表"]],
["client/src/Snippets.tsx", ["问答与建议核心", "这条片段的标记与计数", "粘贴与截图 OCR", "待确认草稿", "片段总数与列表范围"]],
["client/src/Cards.tsx", ["这张卡的出处与复用数", "知识卡总数与排序", "复用账本"]],
["client/src/Tags.tsx", ["主题聚合与计数"]],
["client/src/Reader.tsx", ["正文、章数、版本与阅读位置", "选文出处"]],
["client/src/App.tsx", ["访问状态", "加载状态"]],
];

function check(files) {
const failures = [];
let n = 0;
const ok = (cond, name) => { n += 1; if (!cond) failures.push(name);};

for (const [name, pf, pn, uf, un] of PAIRS) {
ok((files[pf]?? "").includes(pn), `${name}: production needle missing in ${pf}`);
ok((files[uf]?? "").includes(un), `${name}: disclosure needle missing in ${uf}`);
}
let surfaceCount = 0;
for (const [file, titles] of SURFACES) {
for (const t of titles) {
surfaceCount += 1;
ok((files[file]?? "").includes(`title="${t}"`), `surface ${t} missing in ${file}`);
}
ok((files[file]?? "").includes('from "./Provenance"'), `${file} imports Provenance`);
}
ok(surfaceCount === 21, `surface inventory is 21 (got ${surfaceCount})`);

// Container: expandable, named, dynamic missing line, no data access.
const prov = files["client/src/Provenance.tsx"]?? "";
ok(prov.includes("<details") && prov.includes("<summary"), "disclosure is expandable details/summary");
ok(prov.includes("来源、公式与缺失项：{title}"), "summary names the surface");
ok(prov.includes("当前缺失项："), "dynamic missing line");
ok(!/api\.|useMutation|useQuery|fetch\(/.test(prov), "container performs no data access");

// Labels: all five used; inference/OCR outputs labeled 推断值.
const ui = SURFACES.map(([f]) => files[f]?? "").join("\n");
for (const label of ["【原始记录】", "【派生值】", "【推断值】", "【计划值】", "【自设值】"]) {
ok(ui.includes(label), `label ${label} used`);
}
ok(ui.includes("【推断值】Muse 的解释与「建议核心」是 AI 推断产出"), "QA answer labeled inference");
ok(ui.includes("【推断值】截图 OCR 是 AI 视觉推断的候选文字，不是原始事实"), "OCR labeled inference");
ok(ui.includes("【推断值】Muse 思考提示"), "think prompt labeled inference");
ok(ui.includes("未记录/无法确认"), "honest unknown wording present");
ok(!ui.includes("【原始记录】Muse 的解释"), "inference never dressed as raw record");
// No invented plan/score claims in disclosures.
ok(ui.includes("此处无【计划值】"), "dashboard states no plan value");
ok(ui.includes("不显示阅读百分比"), "reader states no percentage");

// Reader dialog focus trap untouched by this layer.
const reader = files["client/src/Reader.tsx"]?? "";
ok(reader.includes("handleDialogKeyDown") && reader.includes("focusDialogInitial") && reader.includes("restoreDialogFocus"), "reader focus trap still wired");
ok(reader.includes('role="dialog"') && reader.includes('aria-modal="true"'), "reader dialog semantics intact");

return { n, failures};
}

const files = Object.fromEntries(FILES.map((f) => [f, readFileSync(join(root, f), "utf8")]));
const base = check(files);
let checks = base.n;
const failures = [...base.failures];

// Mutation checks: each in-memory flip must turn the checker red.
const MUTATIONS = [
["curve cap 3700->365", A, "i < 3700", "i < 365"],
["savor divisor", A, ") / 86400000,", ") / 3600000,"],
["recent 5->3", A, "recentReuses: [...lib.reuses].slice(-5)", "recentReuses: [...lib.reuses].slice(-3)"],
["qa history 6->2", "client/src/Snippets.tsx", "turns.slice(-6)", "turns.slice(-2)"],
["list 10->25", "client/src/Snippets.tsx", "saved.slice(0, 10)", "saved.slice(0, 25)"],
["sessions 20->50", "client/src/Books.tsx", "reverse().slice(0, 20)", "reverse().slice(0, 50)"],
["chunk 4->8", "client/src/Books.tsx", "const chunkSize = 4;", "const chunkSize = 8;"],
["debounce 600->100", "client/src/Reader.tsx", "}, 600);", "}, 100);"],
["delete curve disclosure", "client/src/Home.tsx", 'title="累计知识卡曲线"', 'title="曲线"'],
["relabel OCR as raw", "client/src/Snippets.tsx", "【推断值】截图 OCR", "【原始记录】截图 OCR"],
["drop focus trap", "client/src/Reader.tsx", "handleDialogKeyDown", "handleKeys"],
];
for (const [name, file, from, to] of MUTATIONS) {
checks += 1;
if (!files[file].includes(from)) { failures.push(`mutation ${name}: anchor missing`); continue;}
const mutated = {...files, [file]: files[file].split(from).join(to)};
if (check(mutated).failures.length === 0) failures.push(`mutation ${name}: checker stayed green`);
}

console.log(`validate-l2-provenance: ${checks - failures.length}/${checks} checks passed (${PAIRS.length} cross-locked pairs, 21 surfaces, ${MUTATIONS.length} mutations)`);
if (failures.length) {
for (const f of failures) console.error(`FAIL: ${f}`);
process.exit(1);
}
