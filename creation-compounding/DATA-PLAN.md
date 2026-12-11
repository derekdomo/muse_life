# Data Plan

No external data sources: the artifact is populated by user input and its own actions. If that changes, finalize the plan again with a `data_plan` object carrying the `markdown` body.

## L2.1 provenance （来源、公式与缺失项，2026-12-10）

Every user-visible conclusion, count, judgement, chart and status surface
carries an adjacent expandable 「来源、公式与缺失项」 note
(`PROVENANCE_SPECS` in `client/src/App.tsx`, 12 specs: week summary, week
project cards, this-week entries, accumulation chart, project cards, stage
ruler, ledger, reconciliation, both entry forms, forbidden and load-error
states). Values are text-labelled (stored as entered),
(deterministic counting/judgement over stored rows) or
(the owner's written next milestone); the app holds no
inference, estimate or score, and the notes say so. Each formula restates
the code as shipped (`getDashboard` in `server/src/actions.ts` or the named
client rendering rule), including the awkward edges: stage position is the
first unmarked stage (skipped stages do not advance it), future-dated rows
count in totals but weeks after the current week never enter the chart
(520-week cap; an all-future ledger renders the empty chart copy), duplicate
rows stay counted until hand-cleaned, ledger order is write order (id desc),
not date order, evidence is never fetched or verified, and stage marks
require no evidence. Dynamic 「当前缺失」 lines are computed from the same
dashboard payload at render time. `validate-l2-provenance.mjs` locks the
contract: it evaluates the real specs/builders, cross-checks the copy
against production source, runs the real `getDashboard` handler on synthetic
in-memory databases to prove the stated formulas, and mutation-controls the
checks. No formula, threshold, schema, permission or stored data changed.

## L2.3 mutation states （保存三态，2026-12-10）

Every client mutation shows visible text states — ◐ saving, ✓ saved,
⚠ error (symbol via the `[role="alert"]` CSS rule) plus fixed Chinese
wording, never colour alone — through one `MutationStatusLine` in
`client/src/App.tsx`. Audited inventory: 7 client mutations
(`setStage`, `clearStage`, `updateProject`, `deleteProject`,
`addProgress`, `deleteProgress`, `addProject`; duplicate cleanup rides
`deleteProgress`/`clearStage`); `getDashboard` is the only other server
action and is read-only, so no server write entry is uncalled. Each
mutation now takes explicit variables captured in `onMutate`: a failure
(transport error or business rejection — `ok !== true`, `forbidden`,
`duplicate`, `project_deleted`) keeps the typed input and selection
(the deleted-project path no longer clears the selection) and offers a
「重试」 button resubmitting the exact failed variables; nothing claims
saved before the server answers ok. Saved text lives in component state
the refetch does not clear (stable keys, edit form's ✓ renders outside
the closing form, add-project form stays open); deletions, whose card
unmounts on refetch, also post to an App-level banner that stays until
dismissed. Client presentation only: no formula, threshold, schema,
permission, structure or stored data changed, and no real mutation was
triggered. `validate-l2-mutation-states.mjs` locks the contract
(inventory re-derived from the server actions, per-mutation three
states / exact retry / rejection-as-failure / non-optimistic, input
retention) with in-memory mutation controls.

## L2.4 state designs （六类状态独立设计，2026-12-10）

The only read path is the `getDashboard` query; every surface (nav,
data-time line, reconciliation, week summary, partial-data section,
week project cards, this-week entries, accumulation chart, project
cards + stage ruler, ledger filter/groups, both forms) renders from
that payload. `dashboardReadState` decides read states once:
forbidden outranks everything (⊘ 无权限， explicitly not empty and
not a failure, nothing leaked), pending with no payload is ◐ 正在读取
naming what is being read (never a fake empty; refetch keeps the
current data and says so), and ⚠ 读取失败 splits into no-data
(no numbers, not an empty ledger) vs kept-data (previous payload
stays, its real read time named), both with a read-only retry.
True empties （∅ 确实为空） state the read succeeded and are named per
surface (projects week/projects/form, ledger, this week with the
all-time total, chart); the ledger filter's ⌕ 筛选无符合项 is separate,
names the project and the full total, and offers a clear-filter
control. ◑ 部分数据 renders what exists and names each gap with the
conclusion it blocks (no entries / no stage marks per named project,
unfilled milestones, future-dated and all-future records, orphan
entries; the all-future chart is partial, not empty) — missing is
never read as 0 progress. There is no sync job and no pre-existing
freshness threshold, so ◷ 数据时间 shows real timestamps only (read
time, server today, last entry date) with no invented freshness
verdict. All controls keep a 44px floor (`theme.css`). Presentation
only: no formula, threshold, permission, save-state machine, schema
or stored data changed; no real mutation was triggered. The L2.1
load-error/chart copy was updated to stay true.
`validate-l2-state-designs.mjs` executes the real pure chunk, pins
the wiring, and mutation-controls the decision, notices and floor.
