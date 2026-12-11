// H-UI-002 (first-screen layering) + H-FRESH-001 (per-source hero status)
// validation. Runs the REAL production functions (todayConclusion,
// weekFocusTeaser) extracted verbatim from client/src/App.tsx over
// synthetic data only, plus wiring checks on the layered structure:
// hero holds only the three layers, the sunk blocks render below it
// exactly once, and the deleted duplicate blocks stay deleted.
// Pure Node, no deps. Mutation: dropping the missing-input naming in
// todayConclusion must change the no-readiness outcome.
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const clientSrc = readFileSync(new URL('./client/src/App.tsx', import.meta.url), 'utf8');

let passed = 0;
let failures = 0;
function check(name, ok, note = '') {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}${note ? ` (${note})` : ''}`);
}
function matchDelim(s, start, open, close) {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === open) depth++;
    else if (s[i] === close) { depth--; if (depth === 0) return i; }
  }
  throw new Error('unbalanced delimiters');
}
function extractFunction(source, name) {
  const idx = source.search(new RegExp(`function ${name}\\(`));
  if (idx < 0) throw new Error(`function ${name} not found`);
  const openParen = source.indexOf('(', idx);
  const closeParen = matchDelim(source, openParen, '(', ')');
  // Skip an optional `: { ... }` return-type annotation before the body.
  let scan = closeParen + 1;
  while (source[scan] === ' ' || source[scan] === '\n') scan++;
  if (source[scan] === ':') {
    const typeStart = source.indexOf('{', scan);
    scan = matchDelim(source, typeStart, '{', '}') + 1;
  }
  const bodyStart = source.indexOf('{', scan);
  const bodyEnd = matchDelim(source, bodyStart, '{', '}');
  return source.slice(idx, bodyEnd + 1);
}
function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

// ---------- Wiring: three layers in the hero, everything else sunk ----------
const heroStart = clientSrc.indexOf('function WhoopHero(');
const heroEnd = clientSrc.indexOf('function SevenDayFacts(', heroStart);
const heroSrc = clientSrc.slice(heroStart, heroEnd);
check('hero renders per-source lines (healthLine + strengthLine)', heroSrc.includes('source.healthLine') && heroSrc.includes('source.strengthLine'));
check('hero no longer renders the drivers grid (dedupe)', !heroSrc.includes('whoop-drivers'));
check('hero no longer renders SevenDayFacts or WeekReviewPanel', !heroSrc.includes('<SevenDayFacts') && !heroSrc.includes('<WeekReviewPanel'));
check('hero keeps the three score rings + TRIMP note', heroSrc.includes('whoop-scores') && heroSrc.includes('Banister TRIMP'));
check('hero renders the week-focus teaser card', heroSrc.includes('weekFocusTeaser('));
check('teaser button scrolls to the full week review panel', heroSrc.includes('scrollToId("week-review-panel")'));
check('basis button scrolls to the readiness panel', heroSrc.includes('scrollToId("readiness-basis")'));
const todayStart = clientSrc.indexOf('function TodayView(');
const todayEnd = clientSrc.indexOf('function HistoryView(', todayStart);
const todaySrc = clientSrc.slice(todayStart, todayEnd);
// H-VALID-MAINT-001 (2026-10-24): this check asserted the panel
// below the hero on the today page. Owner ruling
// LIFE-DESIGN-001-B1B ③ moved the full panel to the history page;
// replaced by the equivalent new-structure assertion (exactly
// once overall, zero on today, first block of HistoryView).
const historyStart = clientSrc.indexOf('function HistoryView(');
const historySrc = clientSrc.slice(historyStart, clientSrc.indexOf('const GAME_CATEGORY_META', historyStart));
check('full week review panel rendered once, on the history page (B1B move off today)', countOccurrences(clientSrc, '<WeekReviewPanel') === 1 && countOccurrences(todaySrc, '<WeekReviewPanel') === 0 && historySrc.indexOf('<WeekReviewPanel') > -1 && historySrc.indexOf('<WeekReviewPanel') < historySrc.indexOf('<DataStatusPanel'));
check('week review panel carries its anchor id exactly once', countOccurrences(clientSrc, 'id="week-review-panel"') === 1);
check('seven-day facts rendered once, below the hero', countOccurrences(todaySrc, '<SevenDayFacts') === 1 && todaySrc.indexOf('<SevenDayFacts') > todaySrc.indexOf('<WhoopHero'));
// H4.4: the readiness-basis anchor exists on the status-mode
// early-return branch AND the normal panel branch — the suppressed
// panel IS the basis view during a status period. The early return
// makes the two branches mutually exclusive at runtime, so only one
// ever renders. This pin guards the intentional pair against a third
// accidental copy (replaces the old exactly-once pin).
check('readiness basis anchor id on both mutually-exclusive branches (H4.4, exactly two)',
  countOccurrences(clientSrc, 'id="readiness-basis"') === 2
  && clientSrc.includes('if (statusMode.suppressed && statusMode.active)'));
check('standalone 昨日概览 verdict block removed (dedupe)', !todaySrc.includes('昨日概览') && !todaySrc.includes('verdict-title'));
// H-SYNC-DIVERGE-001: L2.4 replaced the missing-note div with a partial
// StateNotice naming each missing field with its OWN H0.2 coverage label.
check('missing note still rendered in TodayView (not hidden)',
  todaySrc.includes('{missing ? <StateNotice kind="partial" text={partialStateLine([`${snapshot.dataDate} ${missing}`]')
  && todaySrc.includes('fieldMissingLabel(snapshot, "restingHr")')
  && todaySrc.includes('fieldMissingLabel(snapshot, "hrv")'));
check('KPI board kept as the single yesterday-metrics presentation', countOccurrences(todaySrc, 'kpi-board') >= 1 && countOccurrences(todaySrc, '<Kpi ') === 4);

// ---------- todayConclusion: real function over synthetic inputs ----------
function buildFns(src) {
  const code = ['todayConclusion', 'weekFocusTeaser'].map((n) => extractFunction(src, n).replace(/^export /, '')).join('\n');
  return new Function(`${stripTypeScriptTypes(code)}\nreturn { todayConclusion, weekFocusTeaser };`)();
}
const { todayConclusion, weekFocusTeaser } = buildFns(clientSrc);
const snap = (over = {}) => ({
  dataDate: '2026-10-22',
  coverageIncomplete: false,
  restingHr: { value: 62 },
  hrv: { value: 41 },
  ...over,
});
const withReadiness = todayConclusion({ status: '状态良好', summary: '恢复不错，可以按计划训练。' }, snap());
check('conclusion with readiness = status + summary verbatim', withReadiness.title === '状态良好' && withReadiness.text === '恢复不错，可以按计划训练。');
// H-SYNC-DIVERGE-001: H0.2 per-field coverage — the conclusion reads each
// missing field's OWN fieldCoverage status, never the global aggregate.
// Fixtures therefore carry fieldCoverage (partial vs missing), and the
// legacy no-fieldCoverage case below must stay 覆盖未确认.
const fc = (restingHr, hrv) => ({ restingHr: { status: restingHr }, hrv: { status: hrv } });
const noReadiness = todayConclusion(null, snap({ restingHr: { value: null }, hrv: { value: null }, coverageIncomplete: true, fieldCoverage: fc('partial', 'partial') }));
check('conclusion without readiness says 数据不足', noReadiness.title === '数据不足');
check('conclusion names the missing inputs', noReadiness.text.includes('静息心率') && noReadiness.text.includes('HRV'));
check('conclusion distinguishes 还没同步完 when coverage incomplete', noReadiness.text.includes('还没同步完'));
const noReadinessWorn = todayConclusion(null, snap({ restingHr: { value: null }, fieldCoverage: fc('missing', 'complete') }));
check('conclusion: legacy snapshot without fieldCoverage stays 覆盖未确认 (global flag never relabels a field)',
  todayConclusion(null, snap({ restingHr: { value: null }, coverageIncomplete: true })).text.includes('覆盖未确认')
  && !todayConclusion(null, snap({ restingHr: { value: null }, coverageIncomplete: true })).text.includes('还没同步完'));
check('conclusion distinguishes 当天没戴表 when coverage complete', noReadinessWorn.text.includes('当天没戴表') && !noReadinessWorn.text.includes('还没同步完'));
check('conclusion deterministic', JSON.stringify(todayConclusion(null, snap())) === JSON.stringify(todayConclusion(null, snap())));

// Mutation: remove the missing-input naming -> the no-readiness text must change.
const mutatedSrc = clientSrc.replace('snapshot.restingHr.value === null ? `静息心率无记录（${labelFor("restingHr")}）` : null,', 'null,').replace('snapshot.hrv.value === null ? `HRV 无记录（${labelFor("hrv")}）` : null,', 'null,');
check('mutation source actually differs', mutatedSrc !== clientSrc);
if (mutatedSrc !== clientSrc) {
  const mutated = buildFns(mutatedSrc);
  const mutatedOut = mutated.todayConclusion(null, snap({ restingHr: { value: null }, hrv: { value: null }, coverageIncomplete: true, fieldCoverage: fc('partial', 'partial') }));
  check('mutation (drop missing naming) changes outcome', !mutatedOut.text.includes('静息心率'));
}

// ---------- weekFocusTeaser: real function over a synthetic review ----------
const teaser = weekFocusTeaser({ focus: '固定睡眠窗口', reviewWindow: { start: '2026-10-16', end: '2026-10-22' } });
check('teaser returns the focus line verbatim', teaser.focusText === '固定睡眠窗口');
check('teaser window label uses month/day of both ends', teaser.windowLabel === '复盘窗 10月16日–10月22日');

console.log(`\nvalidate-hero-layers: ${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
