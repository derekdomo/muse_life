// L2.1 provenance validator: static cross-lock of disclosure text vs production code.
// No real financial data. Run: bun validate-l2-provenance.mjs
import { readFileSync, existsSync} from "node:fs";
import { dirname, join} from "node:path";
import { fileURLToPath} from "node:url";
const root = dirname(fileURLToPath(import.meta.url));
const read = (p) => existsSync(join(root,p))? readFileSync(join(root,p),"utf8"): "";
const FILES = {
prov:"client/src/Provenance.tsx", app:"client/src/App.tsx", trading:"client/src/TradingTab.tsx",
options:"client/src/OptionsTab.tsx", actions:"server/src/actions.ts", overview:"server/src/overviewUpgrade.ts",
optionsSrv:"server/src/optionsTab.ts", recurring:"server/src/recurringCharges.ts",
forecast:"server/src/cashFlowForecast.ts", tx:"server/src/txReviewQueue.ts",
};
let src = Object.fromEntries(Object.entries(FILES).map(([k,p])=>[k,read(p)]));
// [disclosure substring, production file key, production substring]
const LOCKS = [
[">7 天","app","ageDays > 7"],[">25%","app","holding.share > 0.25"],
["≥0.5 个月","app","Math.abs(diff) >= 0.5"],["≥1000 且 ≥5%","app","Math.abs(delta) >= 1000 && Math.abs(delta) / prevLoans >= 0.05"],
["近 3 个有效完整月","app","valid.slice(-3)"],["0.80","app",'? 0.8 : 1;'],
["×12×25","app","monthlySpend * 12 * 25"],["最近 7 个已记录日","app","count = 7"],
["2026-10-24","app",'INVEST_DAILY_ERA_START_CLIENT = "2026-10-24"'],
["6 倍","app","averageMonthlySpend * 6"],
["近 12 个完整有效月","actions","validCompleteMonths(months).slice(-12)"],
["÷0.04","actions","annualSpend / 0.04"],["500 只","actions","MAX_ALL_HOLDINGS = 500"],
["至多 5 项","overview","OVERVIEW_ACTION_LIMIT = 5"],["14 天","overview","EARNINGS_LOCK_WINDOW_DAYS_OVERVIEW = 14"],
["30 天","overview","WASH_SALE_WINDOW_DAYS = 30"],["ACT/365","overview","flow.days / 365"],
["|差|>0.01","overview","Math.abs(difference) > 0.01"],
["无风险利率 4%","optionsSrv","BS_RISK_FREE_RATE = 0.04"],["未来 90 天","optionsSrv","TIMELINE_HORIZON_DAYS = 90"],
["50% 线","optionsSrv","CAPTURED_TARGET_FRACTION = 0.5"],["上限 2 次","optionsSrv","ROLL_LIMIT = 2"],
["21 天管理节点","optionsSrv","MANAGEMENT_NODE_DTE = 21"],["上限为组合 25%","optionsSrv","CONCENTRATION_CAP_FRACTION = 0.25"],
["周 6–8 天","recurring",["minIntervalDays: 6, maxIntervalDays: 8","[6, 8]"]],
["月 27–33 天","recurring",["minIntervalDays: 27, maxIntervalDays: 33","[27, 33]"]],
["季 85–95 天","recurring",["minIntervalDays: 85, maxIntervalDays: 95","[85, 95]"]],
["年 360–370 天","recurring",["minIntervalDays: 360, maxIntervalDays: 370","[360, 370]"]],
["历史 ≥3 笔","tx","AMOUNT_ANOMALY_MIN_HISTORY = 3"],["中位数×3","tx","AMOUNT_ANOMALY_MEDIAN_MULTIPLIER = 3"],
["95 分位","tx","AMOUNT_ANOMALY_PERCENTILE = 0.95"],
["默认前 50 笔","trading","CLOSED_PREVIEW = 50"],["默认前 100 笔","trading","JOURNAL_PREVIEW = 100"],
["未来 90 天（可看 30/60/90）","app","useState<30 | 60 | 90>(90)"],
["储蓄率＝(当月收入−总支出)÷收入","app","(current.income - current.totalSpend) / current.income"],
["已捕获＝1−模型价÷卖出权利金","options","已捕获比例 = 1 − 模型价 ÷ 卖出权利金"],
];
function check(s){
const errs=[];
const ids=[...s.prov.matchAll(/^\s*(\w+):\{title:/gm)].map(m=>m[1]);
if(ids.length<50) errs.push(`only ${ids.length} surfaces`);
const used=new Set();
for(const k of ["app","trading","options"]){
for(const m of s[k].matchAll(/<Provenance id="(\w+)"/g)) used.add(m[1]);
for(const m of s[k].matchAll(/"[^"]+":"(\w+)"/g)) if(ids.includes(m[1])) used.add(m[1]);
}
for(const id of ids) if(!used.has(id)) errs.push(`surface not rendered: ${id}`);
for(const id of used) if(!ids.includes(id)) errs.push(`unknown id rendered: ${id}`);
// each entry: source/formula/labels/missing + a text label
for(const line of s.prov.split("\n").filter(l=>/^\s*\w+:\{title:/.test(l))){
for(const f of ["source:","formula:","labels:","missing:"]) if(!line.includes(f)) errs.push(`missing ${f} in ${line.slice(0,30)}`);
if(!/\$\{[RDIPS]\}|【/.test(line)) errs.push(`no value label in ${line.slice(0,30)}`);
}
for(const lab of ["【原始值/原始记录】","【派生值】","【推断值】","【计划值】","【自设值】"])
if(!s.prov.includes(lab)) errs.push(`label absent ${lab}`);
if(!s.prov.includes("未记录/无法确认")) errs.push("honest-unknown wording absent");
if(!s.prov.includes("来源、公式与缺失项")||!s.prov.includes("当前缺失项")) errs.push("disclosure chrome absent");
// dynamic missing wiring count
const dyn=(s.app+s.trading+s.options).match(/currentMissing=\{|provenanceMissing=\{/g)?.length??0;
if(dyn<35) errs.push(`dynamic missing wirings ${dyn} < 35`);
for(const [text,file,code] of LOCKS){
if(!s.prov.includes(text)) errs.push(`disclosure lost: ${text}`);
if(s[file] && !(Array.isArray(code)?code:[code]).some(c=>s[file].includes(c))) errs.push(`production drift ${file}: ${code}`);
if(!s[file]) errs.push(`production file missing ${file}`);
}
return {errs,ids,dyn};
}
const base=check(src);
let pass=0,fail=0;
const ok=(name,cond)=>{ if(cond){pass++}else{fail++;console.log("FAIL",name)}};
ok("base clean: "+base.errs.join(" | "), base.errs.length===0);
console.log(`surfaces=${base.ids.length} locks=${LOCKS.length} dynamicWirings=${base.dyn}`);
// mutations must flip red (in-memory only)
const mut=(name,fn)=>{ const s={...src}; fn(s); ok("mutation "+name, check(s).errs.length>0);};
mut("disclosure threshold",s=>{s.prov=s.prov.replace(">7 天",">9 天")});
mut("production threshold",s=>{s.app=s.app.replace("ageDays > 7","ageDays > 9")});
mut("remove surface render",s=>{s.app=s.app.replace('<Provenance id="calendar"','<span data-x="calendar"')});
mut("drop label",s=>{s.prov=s.prov.replaceAll("【推断值】","x")});
mut("FIRE rate drift",s=>{s.actions=s.actions.replace("annualSpend / 0.04","annualSpend / 0.05")});
mut("BS rate drift",s=>{s.optionsSrv=s.optionsSrv.replace("BS_RISK_FREE_RATE = 0.04","BS_RISK_FREE_RATE = 0.03")});
console.log(`validate-l2-provenance: ${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
