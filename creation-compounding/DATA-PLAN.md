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
