# Data Plan

## User-owned training data

- Source: entries created through the artifact's workout actions and stored in `app.db`.
- Used for: active workout state, set completion, weight/repetition history, progression prefill, recent history, and the calendar-week review.
- Refresh: queries invalidate immediately after each mutation.
- Empty state: the artifact asks the user to complete a first workout and does not invent history.

## Cross-artifact sync read

- Consumer: 健康看板 (space-4) refreshes its strength summary by spawning a task that reads this artifact's published `getDashboard` action (`recent_limit` 20) and saves the derived summary into its own snapshot.
- Access rule: that sync invocation travels the daemon's internal action channel and carries no browser viewer, so `getDashboard` accepts the owner or a no-viewer internal invocation. Any invocation carrying a non-owner viewer still returns `forbidden` with zero data, and all write actions remain strictly owner-only.

## Completion receipt read-back (W4.3-D1)

- `getDashboard` accepts an additive optional argument `receipt_workout_id`. When present, the response additionally carries `receipt` (that exact completed workout, read back by id — never a "most recent" substitute; null when the id is unknown or not completed) and `receipt_previous` (per exercise of that workout, the most recent earlier completed workout of the same routine containing the same exercise key, with its completed/total set counts and completion time).
- Compatibility: both fields are optional and omitted entirely when the argument is absent, so existing consumers (including the 健康看板 sync above, which passes only `recent_limit`) receive byte-identical responses and may ignore the new fields. The read runs under the same owner / sync-channel gate as the rest of `getDashboard`; no write action changes.

## Curated technique videos

The exercise-guide dialogs contain original short form cues plus public human-demonstration videos. The artifact never fetches or hosts video bytes. Guides with a frame demo keep an outbound link to their video; the 9 guides without a demo image show text cues plus the outbound teaching-video link card only — no embedded player (see "Embedded teaching-video playback — REMOVED 2026-11-01" below).

- Barbell bench press: https://www.youtube.com/watch?v=CjHIKDQ4RQo
- Standing overhead press: https://www.youtube.com/watch?v=EK511FpyDEg
- Incline dumbbell press: https://www.youtube.com/watch?v=oZVCBM9f8Eo
- Chest dips: https://www.youtube.com/watch?v=2HYAeF6o7Bc
- Dumbbell lateral raise: https://www.youtube.com/watch?v=z-kOn7flIZg
- Wide-grip lat pulldown: https://www.youtube.com/shorts/UAlGHwshYBM
- Underhand lat pulldown: https://www.youtube.com/watch?v=UkgDc61gRcM
- Close seated cable row: https://www.youtube.com/watch?v=O9nVMz5osqY
- Wide versus close seated cable row: https://www.youtube.com/shorts/mJLT0tChvFM
- Seated cable face pull: https://www.youtube.com/watch?v=4UhV4cCkugM
- Cable rope curl: https://www.youtube.com/watch?v=dLRVpRC4L3Y
- Squat technique: https://www.youtube.com/watch?v=nEQQle9-0NA
- Romanian deadlift: https://www.youtube.com/watch?v=aa57T45iFSE
- Bulgarian split squat: https://www.youtube.com/watch?v=DeCnHqrN22U
- Lying leg curl: https://www.youtube.com/shorts/tLyA9uXn5Wo

### Teaching videos for the 9 movements without a demo image (added 2026-10-19, owner-approved)

The 9 guides that have no demo image (see the "Searched and NOT shipped" section below) now carry an outbound 「教学视频」 link in the guide dialog instead, labelled in the UI as an external teaching video （外部教学视频） with the channel named. The 3 text cues of each guide are unchanged. Every link was verified before shipping — the deep-research pass read each YouTube watch page live (title, channel, captions/description, on-screen form), and 8 of the 9 were re-opened and re-checked by the builder; the push-up-plus page returned HTTP 429 on the builder's re-check, so that one rests on the researcher's live watch-page verification. Research directory: `~/workspace/research_notes/space6-teaching-videos-9-exercises-20261020-0605` (report.md + one note per exercise).

- Supine chin tuck (`supine-chin-tuck`): https://www.youtube.com/watch?v=qFEBNu4vwSg — "Supine Chin Tuck", FitLife Fitness, Aquatics and Physical Therapy (0:39). Verified: supine, head flat on the mat/table, no pillow.
- Prone Y-T-W (`prone-ytw`): https://www.youtube.com/watch?v=QdGTI4Lshg4 — "Prone Y T W", The Active Life (0:31). Verified: prone face-down, working through the Y, T and W positions.
- Thoracic extension (`thoracic-extension`): https://www.youtube.com/watch?v=81kPLsMt6wY — "Foam Roller Thoracic Spine Extensions", The Barbell Physio (0:50). Verified: supine over a support at the upper back, hands behind head, hips on the floor. Caveat, stated in the UI source label: this is the foam-roller version of the same extension pattern, not the bench-edge setup — no qualified-channel bench-edge version (supine, butt on floor, hands behind head) could be verified; a bench-edge Short from an unverified channel with bridged-hip form was rejected, as were the kneeling elbows-on-bench mobilisations sold under the same name.
- Single-leg balance taps (`single-leg-balance`): https://www.youtube.com/watch?v=QOUYmI6Snqs — "Balance Exercise: Single Leg Balance + 3 Way Tap", Body Balance Physical Therapy Lakeway (0:40). Verified: Dr. Chonko PT, DPT demonstrates forward, lateral and backward taps while the stance leg stabilises.
- Home Bulgarian split squat (`home-bulgarian-split-squat`): https://www.youtube.com/watch?v=hiLF_pF3EJM — "Stop F*cking Up Bulgarian Split Squats (PROPER FORM!)", ATHLEAN-X / Jeff Cavaliere MSPT, CSCS. Verified: rear foot on bench, front leg does the work, full setup tutorial. The video loads with dumbbells; the home guide holds one plate at the chest — same movement pattern, noted in the UI source label.
- Tibialis raise (`tibialis-raise`): https://www.youtube.com/watch?v=VzIcGAgBiaM — "Tibialis Wall Raises (Exercise Demo)", The Barefoot Sprinter (0:25). Verified: back/hips against the wall, heels on the ground, forefeet lifted toward the shins — the wall version in the guide.
- Wall sit (`wall-sit`): https://www.youtube.com/watch?v=RG7z0P9qrLk — "Wall Sit", E3 Rehab Exercise Library (0:10). Verified: back flat against the wall, knees ~90°, held isometrically.
- Reverse pec deck (`reverse-pec-deck`): https://www.youtube.com/watch?v=5YK4bgzXDp0 — "Machine Reverse Flye", Renaissance Periodization (0:13). Verified: seated facing the pad, chest against it, arms opening backward to the sides for the rear delts — the REVERSE direction, distinct from the same channel's separate forward pec-deck video.
- Push-up plus (`push-up-plus`): https://www.youtube.com/watch?v=huGj4aBk9C4 — "Scapular Push Up", Marcus Filly (Functional Bodybuilding) (0:15). Verified by the research pass on the watch page: high plank, arms completely straight, protraction/retraction only — not a regular bent-elbow push-up. (Corroborating narrated tutorial also checked in research: Precision Movement, https://www.youtube.com/watch?v=fLAf2YG4flw — not linked in the UI; one link per exercise.)

### Embedded teaching-video playback — REMOVED (2026-11-01, W6.2-LOCAL-DEMO-001)

Removal record. An embedded YouTube player for the 9 no-demo guides was added earlier on 2026-11-01 and removed the same day at the owner's correction: 「我不想嵌入YouTube，只要想你之前加的那种简单动图就好了」. Changed files: `client/src/App.tsx` (the `youtubeEmbedUrl` converter function deleted in full, the `videoEmbedUrl` computation in `ExerciseGuideDialog` deleted, and the `<div className="guide-video-embed">` iframe rendering block and its comments deleted), `client/src/theme.css` (the `.guide-video-embed` and `.video-embed-media` styles, including the iframe child selector, deleted), `validate-video-embed.mjs` (rewritten to assert the removal), and this section of `DATA-PLAN.md`. After removal the guide dialogs are back to the pre-embed state: guides with real frames play the local dual-frame loop as before; the 9 guides without a demo image show text cues plus the retained outbound 「看真人教学视频」 link card (opens YouTube externally) — no player placeholder, no iframe, no auto-loaded remote cover, and no third-party script or media request from the dialog. All 9 video URLs are unchanged, all guide text cues are unchanged, and the 20 real-frame demo mappings/assets/presentation are unchanged. No new imagery was added in this change: the 9 AI-generated candidate demo pairs remain under owner review and are NOT shipped. Verified by the rewritten `validate-video-embed.mjs` (asserts no iframe, no `youtube.com/embed` reference, the 9 no-demo guides carry only text plus the retained outbound link, and zero third-party media requests from the dialog).

## Exercise demo animations (W6.2, home routines)

Each home-routine exercise guide (Home A posture + Home B snowboard, plus the shared `tibialis-raise`) carries a looping demonstration in its guide dialog, next to the existing 3 text cues:

- Real photo pairs (start/end frames crossfading in a loop), copied into `client/src/assets/` as owned bytes from free-exercise-db (Open Public Domain Exercise Dataset, Unlicense; license text verified in the repo's `LICENSE.md` on 2026-10-19, and each pair visually checked against the movement before use): `side-external-rotation` ← External Rotation 0/1, `bench-step-up` ← Dumbbell Step Ups 0/1, `dead-bug` ← Dead Bug 0/1, `side-plank` ← Side Bridge 0/1.
- Hand-drawn stick-figure SVG (SMIL) looping animations in `client/src/ExerciseDemo.tsx` for the 8 movements the open dataset has no accurate match for: chin tuck, prone Y-T-W, thoracic extension, single-leg balance, Bulgarian split squat, calf raise, tibialis raise, wall sit. The dataset's standing calf-raise photos are a distant machine shot whose ankle motion is unreadable, so the calf raise deliberately uses a figure instead of a near-miss photo.

## Exercise demo animations (gym Push/Pull/Legs completion, 2026-10-19)

Every gym guide now carries a looping demonstration in the same guide dialog, next to its existing 3 text cues and (where present) its verified video link. Home-routine coverage was re-verified complete in source before this slice (all 4 Home A + all 8 Home B keys already had demos), so the plan's 30 distinct exercise keys are now covered 30/30.

- Real photo pairs from the same free-exercise-db source (Unlicense; license text re-verified in the repo's `LICENSE.md` on 2026-10-19), each pair visually checked frame by frame against the plan's version of the movement before copying into `client/src/assets/`: `barbell-bench` ← Barbell Bench Press - Medium Grip 0/1, `incline-dumbbell-press` ← Incline Dumbbell Press 0/1, `dips` ← Parallel Bar Dip 0/1 (both frames fully suspended; the dataset's Chest Version pair starts standing on the machine's steps, so it was not used), `wide-lat-pulldown` ← Wide-Grip Lat Pulldown 0/1, `close-lat-pulldown` ← Underhand Cable Pulldowns 0/1, `close-seated-row` ← Seated Cable Rows 0/1, `face-pull` ← Face Pull 0/1, `rope-curl` ← Cable Hammer Curls - Rope Attachment 0/1, `back-squat` ← Barbell Squat 0/1, `romanian-deadlift` ← Romanian Deadlift 0/1, `lying-leg-curl` ← Lying Leg Curls 0/1, `bulgarian-split-squat` ← Split Squat with Dumbbells 0/1 (that entry is in fact the Bulgarian split squat — rear foot on a bench, dumbbells at the sides; the pair is portrait and renders at a 3/4 aspect ratio instead of the usual 3/2).
- Hand-drawn stick-figure SVG (SMIL) looping animations for the 5 gym movements with no accurate open-dataset match, plus one reuse: standing overhead press (the dataset's barbell shoulder press is seated with back support — a different movement), lateral raise (the dataset pair tops out above shoulder height with a visible shrug, contradicting the guide's shoulder-height cap), wide-grip seated row (no wide-grip seated entry exists; the elevated and rope rear-delt rows are different variants), reverse pec deck (the dataset's Butterfly is the forward pec fly, the exact opposite direction), serratus push-up plus (a regular push-up pair bends the elbows — the plus is a straight-arm scapular movement), and `calf-raise` reusing the home slice's verified calf-raise figure (same step-edge movement).

## AI photorealistic demo pairs — REMOVED (2026-10-19)

The 12 AI-generated photorealistic pairs shipped earlier on 2026-10-19 (`demo-ai-*`, for chin tuck, prone Y-T-W, thoracic extension, single-leg balance, home Bulgarian split squat, tibialis raise, wall sit, standing overhead press, lateral raise, wide-grip seated row, reverse pec deck, push-up plus) were rejected at owner acceptance — several had the movement direction wrong — and have been removed entirely: all 24 `demo-ai-*.jpg` files are deleted from `client/src/assets/` and no code references them. They are replaced by real-video stills where an accurate, cleanly licensed video exists (next section) and by text-only guides where none does. The 16 free-exercise-db real photo pairs are unchanged.

## Real-video still pairs replace the AI pairs (2026-10-19)

Each pair below is two stills extracted with ffmpeg from ONE real demonstration video (same person, same camera), rendered in the guide dialog with the same start ↔ end crossfade loop as the photo pairs, with a caption naming the source. Every candidate video was frame-checked against the guide's setup/cues before use; the extraction timestamps are the verified start/end positions of one repetition.

- Standing overhead press (`overhead-press`) → `demo-video-overhead-press-0/1.jpg`. Source video: "Shoulder press - exercise demonstration video" by FitnessScape, Wikimedia Commons — page: https://commons.wikimedia.org/wiki/File:Shoulder_press_-_exercise_demonstration_video.webm — file as returned by the Commons API: https://upload.wikimedia.org/wikipedia/commons/6/69/Shoulder_press_-_exercise_demonstration_video.webm — License: CC BY 3.0 (per the file's Commons extmetadata, verified 2026-10-19). Standing barbell press, back view. Frames at t=5.5s (bar on the upper chest) and t=6.5s (locked out overhead). Both frames are cropped to the top 1280×496 band of the 1280×720 source to exclude the video's burned-in caption box, which overlaps every true bottom position; the person and the movement are untouched (white-run scan of the shipped frames: no caption remnant).
- Dumbbell lateral raise (`lateral-raise`) → `demo-video-lateral-raise-0/1.jpg`. Source video: Pexels video 5319102, "A Man Working Out Using Dumbbell" — https://www.pexels.com/video/a-man-working-out-using-dumbbell-5319102/ — License: Pexels License (free to use; https://www.pexels.com/license/). Standing front view; frames at t=2s (dumbbells at the sides) and t=3s (arms raised to exactly shoulder height, slight elbow bend, no shrug — matching the guide's shoulder-height cap).
- Wide-grip seated row (`wide-seated-row`) → `demo-video-wide-row-0/1.jpg`. Source video: Pexels video 4367642, "A Man Doing a Seated Cable Row" — https://www.pexels.com/video/a-man-doing-a-seated-cable-row-4367642/ — License: Pexels License (free to use). Seated cable row with a wide curved bar; frames at t=14s (arms extended) and t=24s (bar pulled to the lower ribs, elbows travelling back and slightly out — matching the guide's wide-grip cues, distinct from the narrow V-handle close row).
- Calf raise (`calf-raise` gym + `home-calf-raise` home, one shared pair) → `demo-video-calf-raise-0/1.jpg`. Source video: Pexels video 32115656, "Intense Calf Workout in Gym Setting" — https://www.pexels.com/video/intense-calf-workout-in-gym-setting-32115656/ — License: Pexels License (free to use). Close-up of the lower legs on a step platform, forefoot on the edge; frames at t=11s (heels dropped below the step into the stretch) and t=15s (raised onto the toes), knees straight throughout, both frames cropped identically (1080×1440 from the 1440×2560 source).

### Searched and NOT shipped — text-only guides (owner's accuracy rule)

For the remaining 9 movements no accurate, cleanly licensed real video was found on Pexels, Pixabay or Wikimedia Commons (searched 2026-10-19), so their guides keep text cues only — no AI image, no near-miss:

- Supine chin tuck (`supine-chin-tuck`): stock neck videos are standing/seated side stretches — a different movement.
- Prone Y-T-W (`prone-ytw`): no stock video of the bench prone Y-T-W exists in the searched libraries.
- Thoracic extension (`thoracic-extension`): the guide's version is over a bench edge; the only foam-roller footage found (Pexels 4812851) is a different setup filmed top-down, which cannot show the extension.
- Single-leg balance taps (`single-leg-balance`): stock balance videos are yoga poses, not the three-point tap drill.
- Home Bulgarian split squat (`home-bulgarian-split-squat`): Pexels/Pixabay results for split squat were regular squats, walking lunges and plyometric jumps — no rear-foot-elevated demonstration.
- Tibialis raise (`tibialis-raise`): the guide's version leans against a wall; the one dorsiflexion video found (Pexels 38132743) is a standing band-resisted drill — a different setup.
- Wall sit (`wall-sit`): no wall-sit video exists in the searched libraries.
- Reverse pec deck (`reverse-pec-deck`): the one pec-deck video downloaded and checked second-by-second (Pexels 4921622) is the FORWARD fly — arms closing in front of the chest, the exact opposite direction. Rejected.
- Push-up plus (`push-up-plus`): available push-up videos (e.g. Pexels 4367576) are regular push-ups with bent elbows; the plus is a straight-arm scapular movement, so they would teach the guide's own listed mistake. Rejected.

- Lateral lunge (`lateral-lunge`, added 2026-10-24, W-HOMEB-001): text-only guide prepared ahead of the dated Home B swap — from 2026-11-16 until the first snowboard trip it takes the `bench-step-up` slot at equal volume (2 sets), progressing bodyweight lateral lunge → pulse lunge over three weeks. No demo image, no generated imagery, no video link: no verified real demonstration was sourced for this movement, so it ships text cues only under the same accuracy rule as the 9 above. The swap took effect 2026-11-16 (W-HOMEB-002, migration 0013): the stored `plan_exercises` row is now `lateral-lunge` (2 sets, target '10 每侧'), the day-2 note reads as effective, and `DEFAULT_PLAN_TEMPLATES` / `DEFAULT_PLAN_SCHEDULE` match; see the W-HOMEB-002 chapter at the end of this file.

Also rejected while sourcing the four shipped pairs: seated dumbbell/machine presses (Pexels 4367541, 29569376, 7187395; CDC Commons machine press) for the standing barbell press; a standing dumbbell press (Pexels 5837705, cropped close-up, wrong implement for a barbell guide); biceps-curl videos surfaced under "lateral raise" (Pexels 6326722, 16368952); an outdoor resistance-band row (Pexels 6022753) for the cable row; and a distant calf-machine video with a water-drinking break (Pexels 10315443) in favour of the close-up step video above.

## Editable training plan (2026-10-18 frequency sync)

- Source: persisted plan rows in `app.db` — `plan_exercises` (per-routine ordered templates), `plan_schedule` (Monday–Sunday assignment), `plan_daily_items` (daily posture micro-routine), `daily_completions` (per-day checklist state, keyed by America/Los_Angeles date).
- Seeding: `ensurePlanSeeded` in `server/src/actions.ts` fills any empty plan table from `DEFAULT_PLAN_TEMPLATES` / `DEFAULT_PLAN_SCHEDULE` / `DEFAULT_DAILY_ITEMS` (the user-approved 2026-10-18 frequency design: gym Push/Pull/Legs heavy 3x, Home A posture 2x/week, Home B snowboard 1x/week ≥48h from leg day, swim 1–2x, daily 5-minute posture micro-routine; taper in the early-December snowboard-trip week is guidance text, not automation).
- `startWorkout` builds sets from the stored template for all five routines (`push`, `pull`, `legs`, `home_posture`, `home_snowboard`); prefill/progression and comparable-history behavior is unchanged.
- `getPlan` / `updatePlan` / `toggleDailyItem` are additive actions; `getDashboard` keeps its prior response shape (existing fields unchanged) so the 健康看板 sync consumer is unaffected. Daily checklist state never gates workout start/finish.
- Upgrade-conflict visibility (W-PLAN-SAFE-001 follow-up): migration 0005 archived duplicate `(routine, exercise_key)` plan rows into `plan_exercise_conflicts` instead of dropping them. Migration 0006 (purely additive; 0005 is never re-run) adds tracking columns (`archived_at`, `resolved_at`, `resolution`, `resolution_selected_id`). While any archive group is unconfirmed, `getPlan` additively exposes `conflicts` / `conflict_count` (routine, exercise key, total candidate count, archive stamp, and every candidate's plan fields — the live copy plus each archived copy); with no unconfirmed conflict both fields are omitted and the response is unchanged. The owner-only `resolvePlanConflict` action closes a group atomically: confirming the live copy, or restoring an archived copy under its original row id (the displaced live copy is archived already-resolved, so no candidate is lost), stamping every row of the group with the chosen row id and the resolution time.
- Concurrency tails (W-PLAN-SAFE-001 P0, 2026-10-19): (1) `getPlan`'s version-bracketed read is bounded at 5 attempts (`PLAN_READ_MAX_ATTEMPTS`); exhaustion returns a typed retryable `read_error` with NO plan body — never a successful response mixing two saves' tables. The client keeps its last good plan/draft on `read_error` and offers a retry. (2) Conflict candidates carry their row `id` and the conflict's `plan_version`; `resolvePlanConflict` requires them back as `expected_candidate_ids` / `expected_plan_version` — both fields must arrive with the request (the version may be null when no token row existed at display time, but must otherwise be a non-negative integer decimal string, and the ids a non-empty integer array). A request missing or malforming either field — an older unbound client above all — gets the typed `outcome: "stale"` rejection before any database write: it fails safe and can never claim a version it never saw. A mismatched binding is the same typed stale failure with zero writes. Inside the decision batch, the FIRST statement is an atomic claim that stamps the still-unresolved group with a decision marker only while the plan version token still equals the bound version; the SECOND statement is the version advance, itself guarded on that claim marker, and every decision statement is guarded on it too — so a claim that stamps zero rows (a save or rival decision landed first) makes the whole batch write zero rows: no version change, no decision writes, and no compensating write afterwards. The winner's rows are never reset by a loser. A repeated identical decision answers `outcome: "already_resolved"` (ok), a different decision against a closed group stays an error. The L0.1 exception is untouched: `getDashboard`'s viewer-less read-only sync channel behaves exactly as before.

## Weekly recommendation logic

- The review uses the viewer's current calendar week (Monday through now) and the stored completed workouts.
- It reports only recorded session and completed-set counts.
- The next-week adjustment is deliberately conservative: retain the existing compound movements and add one unilateral leg exercise (Bulgarian split squat, 3 × 8–10) because the previous leg template contained bilateral squat, hip hinge, and hamstring isolation but no unilateral knee-dominant work.

## RIR + session finish self-report (W3.1, added 2026-11-01)

User-entered only, all optional, additive migration 0009 — no
external source. `workout_sets.rir` (INTEGER NULL, 0–5; NULL = not
recorded) rides the existing per-set autosave chain through
`updateSet` (omitted field = stored value untouched; out-of-range /
non-integer rejected with ok:false, never clamped) and is passed
back by `getDashboard` / history reads as stored. It feeds no
calculation: prefill, progression, and week volume never read it.
`workouts.session_rpe` (INTEGER NULL, 1–10), `workouts.pain_flags`
(TEXT NULL, JSON array of the fixed `PAIN_FLAG_KEYS` vocabulary),
and `workouts.session_notes` (TEXT NULL, trimmed, blank → NULL) are
written only by `completeWorkout` when the finish panel supplies
them; skipping the panel leaves all three NULL. Pain flags surface
exactly one conservative reminder in the finish panel (lower the
intensity, watch the form, stop and seek professional advice if it
persists) — no diagnosis, no automatic plan change. Verified by
`validate-rir-rpe.mjs` (98 checks: real production validators /
encoders / draft functions, skip-all → NULL mapping, stored-form
round-trip, reminder wording, migration + wiring).

## Scroll-position restore (W2.2, added 2026-11-01)

Client presentation only — no server action, schema, or stored-data
change. Each top-level view saves `window.scrollY` under its own
view key (`start`, `active-<workoutId>`) via `useViewScrollRestore`
in `client/src/App.tsx` — in an in-memory map first, mirrored to
`sessionStorage` under the `space6-scroll:` prefix so a reload can
restore too (storage access is guarded; a sandboxed frame may deny
it, and the in-memory copy keeps in-session view switches working
regardless) — and restores it when the user returns to that view
(view switch, reload, or closing the exercise-guide dialog — the
dialog also captures the position on open and restores it on
close, since locking body scroll can shift it). A view with no
saved entry starts at the top; finishing or discarding a workout
clears both the start key and that workout's key, so the start
screen after a workout always begins at the top. Verified by
`validate-scroll-restore.mjs` (24 checks: per-key save/read,
cross-workout isolation, clear semantics, hostile/unavailable
storage, and source wiring).

## Single server progression engine (W3.2, added 2026-11-01)

One server module — `server/src/progression-engine.ts`, pure and
import-free — is now the ONLY progressive-overload rule. It replaced
the two parallel implementations (server `progressionDecision` for
the startWorkout prefill, client `progressionDecision` copy +
`reviewRecommendation` for the weekly review / receipt). All three
consumers go through it:

- **Prefill**: `startWorkout` feeds the engine each exercise's two
  most recent sessions (`selectProgressionSessions` over the same
  per-routine 20-workout window as W1-CONSISTENCY-001) and builds the
  new workout's sets from the verdict.
- **Completion receipt （训练结束总结）**: `getDashboard` with
  `receipt_workout_id` additionally returns `receipt_advice` — the
  engine judging the receipt workout ITSELF (its sets + stored RIR,
  its own pain flags / session RPE), with the most recent earlier
  comparable session as the second input (`selectReceiptSessions`,
  same key-only candidate rule as `selectReceiptPrevious`).
- **Weekly review**: `getDashboard` returns `progression_advice`
  aligned with `comparable_history`; the client only formats the
  verdict (decision, suggested weight converted for display, engine
  reason, basis line + 置信度 + 引擎版本）. The client defines no
  progression rule anymore.

Engine contract: input = up to two sessions of the same exercise
(each: unit, planned set count, per-set weight/reps/RIR/completed,
the source workout's pain flags and session RPE) + target rep range
+ output unit. Output per exercise = decision ∈ {increase, hold,
reduce, insufficient} + suggested weight/reps + completion rate +
reason + confidence (high/medium/low) + `engineVersion`
(`PROGRESSION_ENGINE_VERSION = 1`, carried in every advice entry —
no persisted column was needed, so no migration). Base semantics are
the verified W1.2 rule verbatim (all planned sets done and every
completed set at the cap → +5 lb / +2.5 kg, reps to the range floor;
not all done → hold; a completed set below the floor → one step
down, floor 0; no comparable record — empty / nothing completed /
reps missing / no weighed completed set — → insufficient, and a
bodyweight set is never a 0 load). Layered on top, never replacing
the base: pain flags hold back an increase and are named in the
reason; RIR and session RPE feed reason + confidence only (never
the decision; missing RIR changes nothing); the second session
moves confidence (agreement up, contradiction down). Cross-unit:
session weights are converted into the output unit inside the
engine (LB_TO_KG = 0.45359237, 0.5 rounding — the engine's constant
is asserted equal to the server's long-standing one).

Bodyweight ruling (audit fix, same round): a recorded weight of 0
is bodyweight, never a comparable load — the home routines logged
bodyweight work as 0, and the first audit capture showed those
exercises receiving "+5 lb" increase suggestions on a 0 base,
contrary to rule 4. The engine counts a set as weighed only with a
real positive weight; a 0-weight set defeats the increase like any
unweighed set and an all-0 session is insufficient. This is the one
deliberate verdict change versus the old W1 copy (which treated 0
as weighed); it is asserted in the engine suite and the adapter
parity checks.

Compatibility: the exported server `progressionDecision` survives
as a thin adapter over the engine with identical signature and
verdicts for its whole historical input domain (single session, no
extras; engine "insufficient" maps back to "none") except the
weight-0 reclassification above; the internal
`loadPreviousCompletedSets` helper was removed (its only caller was
the prefill). `getDashboard`'s existing fields are unchanged —
`progression_advice` / `receipt_advice` are additive optionals, so
the 健康看板 sync consumer is unaffected. No schema change, no
migration, no stored data rewritten; rollback = revert the source
files of this round (engine module is additive; consumers fall back
to nothing user-visible beyond losing the advice fields).

### A-class evidence (W3.2)

- `validate-progression-engine.mjs` (new, node): evaluates the REAL
  engine file verbatim over synthetic data only — the behavioral
  suite runs 36 assertions inside one harness check (four verdicts,
  both hold kinds, reduce floor 0 in both units, all insufficient
  shapes, pain hold-back + naming on all three verdicts, RIR
  high/low effects on reason + confidence, RIR decision-invariance
  across 4 scenarios, two-session agreement/contradiction, session
  RPE cap, cross-unit equality both directions, version carriage,
  absent-field = recorded-null equivalence) — plus 8 adapter-parity
  checks against the preserved `progressionDecision`, 5 selection
  checks (`selectProgressionSessions` / `selectReceiptSessions`),
  11 wiring checks （三处消费接线 + client holds no rule), 35 checks
  total, all passing.
- Mutation sensitivity, actually executed: 4 mutants of the engine
  source (lb increment 5→6; pain guard disabled; cap comparison
  `>=`→`>`; RIR headroom threshold 2→99) each make the behavioral
  suite fail (1–10 assertions), proving the suite is not vacuous.
- Live spot-check on the sandbox copy of the data (read-only
  `getDashboard` invocations): engine verdicts for every comparable
  exercise and one full receipt were hand-verified against the
  stored sets they derive from (increase at the cap, hold mid-range,
  reduce with a contradictory previous session at low confidence,
  insufficient for bodyweight) and all matched the W1.2 semantics.
  The actual values are deliberately NOT recorded here or anywhere
  else in this round's files — validators use synthetic fixtures
  only; privacy scan: no personal training data in the new/changed
  files.
- Regression suite (each under its established runner): node —
  validate-progression-engine 35/35, validate-receipt 37/37 (updated
  to feed `receiptExerciseLines` real engine advice instead of the
  deleted client rule), validate-rir-rpe 103/103 (the W3.1
  "progression never reads rir" assertions updated to the W3.2
  contract: RIR bounded to reason/confidence in the one engine),
  validate-start 66/66, validate-muscle-diagram 36/36,
  validate-scroll-restore 26/26; bun — validate-plan-safe 226/226.
- Two stale assertions from earlier rounds, fixed in this round at
  the first audit's direction (assertions only — no product code
  changed for either): validate-week-current's History-focus wiring
  check named an inline `onOpenWorkout={...}` prop from a superseded
  layout; it now asserts the current wiring (ThisWeekSection session
  rows are `<details id={history-workout-<id>}>` and the focus state
  opens that row in place) — 59/59. validate-muscle-receipt expected
  the 30 MUSCLE-MAP.md v1 keys; the shipped map has included
  lateral-lunge since W-HOMEB-001 (2026-10-24), so the expected set
  now includes it (31 keys) — 30/30. After these fixes and the
  weight-0 engine fix, the FULL regression suite is green.
- Full regression run log, re-run after ALL fixes above (engine
  weight-0 fix + the two stale-assertion fixes), 2026-11-01:
  `validate-progression-engine (node): 35 passed, 0 failed`;
  `validate-receipt (node): 37 passed, 0 failed`;
  `validate-rir-rpe (node): 103 passed, 0 failed`;
  `validate-start (node): 66 passed, 0 failed`;
  `validate-week-current (node): 59 passed, 0 failed`;
  `validate-muscle-receipt (node): 30 passed, 0 failed`;
  `validate-muscle-diagram (node): 36 passed, 0 failed`;
  `validate-scroll-restore (node): 26 passed, 0 failed`;
  `validate-plan-safe (bun): 226 passed, 0 failed`.
  Total: 618 checks, 0 failures — the whole suite is green.
- Standing disclosure (not a defect of this round): the security
  review flags `getDashboard`'s `isOwnerOrSyncChannel` gate as
  high. That gate is the owner's own L0.1 exception, decided
  2026-10-17 and recorded in the "Cross-artifact sync read" section
  above: the 健康看板 sync travels the daemon's internal channel
  with no browser viewer, the owner accepted the residual risk, and
  the exception is to be re-reviewed when the platform offers a
  verifiable service identity. W3.2 did not change the gate; it only
  added two read-only advice fields behind it. Restoring a strict
  owner-only gate would break the approved sync, so the gate stands
  by the owner's decision.
- Limitation: the startWorkout prefill path cannot be exercised
  through the sandbox action channel (write actions are owner-only
  and the channel carries no owner viewer); it is covered by the
  engine/selection validators, validate-start's wiring checks, the
  typechecked build, and the identical engine path proven live via
  getDashboard.

## Action-level trends (W3.3, added 2026-11-01)

Per-exercise trends on the history page, additive and read-only —
no schema change, no migration, no stored data rewritten.
`getDashboard` additionally returns `action_trends`: one entry per
(routine, exercise) over the same per-routine 20-completed-workout
windows `comparable_history` reads, computed by the pure builder
`buildActionTrends` in `server/src/action-trends.ts` (the loader
`loadActionTrends` only feeds it `loadRoutineRecentCompleted`
rows; `ComparableSetLike` gained an additive optional
`exerciseName` pass-through). Existing consumers （健康看板 sync)
ignore the field; the forbidden response is unchanged.

Per exercise the entry carries: planned / completed working sets
and their completion rate, total reps over completed sets, total
volume (weight × reps over completed sets with both recorded),
the best set (highest weight × reps among completed sets with a
real positive weight), and an estimated 1RM. All weight-derived
figures are expressed in the entry's display unit — the most
recent session's unit — with other-unit sessions converted first
via the server's LB_TO_KG constant and 0.5 rounding (the trends
module's constant is asserted equal to the engine's).

Estimated 1RM rule (hard constraint, labelled in the UI as
「估算 1RM（Epley 公式）」 with its source set shown): Epley (1985),
1RM = weight × (1 + reps / 30), computed ONLY over eligible sets —
completed, weight > 0, integer reps in 1..12 — after unit
conversion, compared only within the same exercise. Bodyweight
sets (weight 0 / null), missing-weight sets, >12-rep sets and
uncompleted sets never participate, so no fabricated PR exists:
an exercise with no eligible set reports a null estimate and the
UI shows 暂无估算. The client renders the server figures only and
computes no trend or Epley value itself; every figure carries a
text label plus a symbol (✓ completion, ★ best set, ▲ estimated
1RM), never colour alone.

### A-class evidence (W3.3)

- `validate-action-trends.mjs` (new, node): evaluates the REAL
  trends module verbatim over synthetic data only — a behavioral
  suite of 35 assertions (completion rate / total reps / volume /
  best set from one worked example, Epley values at 1/10/12 reps,
  ineligibility for 13 reps / 0 reps / non-integer reps /
  bodyweight 0 / negative / missing weight / missing reps,
  bodyweight-only exercise → null best set + null 1RM with reps
  and completion still counted, >12-rep set counting toward
  volume and best set but never the 1RM, uncompleted sets counted
  only as planned, cross-exercise isolation, unit conversion in
  both directions before comparison, empty shapes) plus constant /
  version checks and 8 wiring checks — 15 checks total, all
  passing.
- Mutation sensitivity, actually executed: 4 mutants of the module
  source (Epley divisor 30→20; 1RM reps cap 12→30; bodyweight
  guard `weight <= 0`→`weight < 0`; completion filter removed)
  each make the behavioral suite fail (6 / 2 / 1 / 7 assertions),
  proving the suite is not vacuous.
- Full regression re-run 2026-11-01, all green:
  `validate-action-trends (node): 15 passed, 0 failed`;
  `validate-progression-engine (node): 35 passed, 0 failed`;
  `validate-receipt (node): 37 passed, 0 failed`;
  `validate-rir-rpe (node): 103 passed, 0 failed`;
  `validate-start (node): 66 passed, 0 failed`;
  `validate-week-current (node): 59 passed, 0 failed`;
  `validate-muscle-receipt (node): 30 passed, 0 failed`;
  `validate-muscle-diagram (node): 36 passed, 0 failed`;
  `validate-scroll-restore (node): 26 passed, 0 failed`;
  `validate-plan-safe (bun): 226 passed, 0 failed`.
  Total: 633 checks, 0 failures. Privacy scan of the new/changed
  files: zero hits (no UUIDs, paths, keys, or real training data;
  validators use synthetic fixtures only).

## Muscle diagram (W6.2, added 2026-10-20)

The guide dialog's front/back muscle diagram is hand-drawn SVG line
art authored in `client/src/MuscleDiagram.tsx` — no external or
generated imagery, no fetched data. Painting derives ONLY from the
exercise's existing `MUSCLE_MAP` entry (MUSCLE-MAP.md v1 primary /
secondary muscle names) via the anatomical placement table
`MUSCLE_NAME_REGIONS` in the same file: a name with no region entry
is never painted or guessed, and an unmapped exercise key renders
the text state 暂无肌群图 while keeping its demo and cues. Primary =
solid Okabe-Ito vermillion fill, secondary = Okabe-Ito blue diagonal
hatch + outline, always with a text legend （主要/次要 + names), so
meaning never rides on colour alone. Verified by
`validate-muscle-diagram.mjs` (23 checks: name/region coverage for
all 30 exercises, shared-region primary-wins overlap, unknown
key/name handling, front-only and back-only exercises).

## Week frequency over the last 4 complete weeks (W3.4, added 2026-11-01)

Per-exercise frequency for the history / review view, additive and
read-only — no schema change, no migration, no stored data
rewritten. `getDashboard` additionally returns `week_frequency`,
computed by the pure builder `buildWeekFrequency` in
`server/src/week-frequency.ts` (no imports; the loader
`loadWeekFrequency` only feeds it completed workouts from the last
42 days plus the CURRENT plan templates and schedule). Existing
consumers （健康看板 sync) ignore the field; the forbidden response
is unchanged.

Definitions (all stated publicly on the page): a complete week is
a Monday-start calendar week in the America/Los_Angeles frame that
has fully ended; the window is the 4 such weeks before the current
week's Monday, and the in-progress week never counts. Per exercise
and week the entry carries completed sets, recorded sets, sessions,
frequency (sessions with at least one completed set), expected sets
(the CURRENT plan's sets-per-session × how often the current
schedule places the routine — there is no plan history, and the UI
discloses that past weeks are judged against today's plan), a
baseline (the median completed-set count of the OTHER window weeks
with a record, present only with at least 2 such weeks), a state
and the server's reason. States: trained （已练） / not_trained
（没练： plan expectation > 0 but no completed set, or a record with
0 completed) / no_record （没记录： no plan expectation and no
record) / reduced （主动减量，推测： completed sets > 0 but at most
half the baseline, against a baseline of at least 4 sets — always
labelled a guess, since a low week can also be a missed log) /
uncertain （无法判断： below plan expectation with no usable
baseline — no classification is invented). Volumes — per-cell and
the per-week global tonnage (weight × reps, kg/lb) — are workload
reference ONLY: `classifyWeekCell` takes no volume parameter, so
tonnage can never influence a state; whether the user progressed
remains the W3.2 engine's and W3.3 trends' judgement. Every state
renders as symbol + text label (✓ / ○ / — / ▼ / ?), never colour
alone, in the same expandable per-exercise rows as W3.3.

### A-class evidence (W3.4)

- `validate-week-frequency.mjs` (new, node): evaluates the REAL
  module verbatim over synthetic data only — a behavioral suite of
  35 assertions (4-week window starts/ends and Monday check,
  current-week and pre-window exclusion, LA-date bucketing across
  the UTC boundary — Sun 20:00 LA and Mon 00:30 LA both land in the
  same week, completed-set counting with uncompleted sets ignored,
  recorded-set and session/frequency counting, cross-exercise
  isolation, all three named states with at least one fixture each
  plus the trained / uncertain fallbacks, even-count baseline
  median, tonnage invariance — ×10 weights flip no state while
  volumes scale — global tonnage arithmetic, direct
  classifyWeekCell boundaries, and empty-input / plan-only
  behaviour) plus constant / version / conversion checks and 9
  wiring checks — 16 checks total, all passing.
- Mutation sensitivity, actually executed: 3 mutants of the module
  source (week start Monday → Sunday; deload threshold 0.5 → 0.1;
  completion filter removed) each make the behavioral suite fail
  (suite throws after assertion failures / 3 / 4 assertions),
  proving the suite is not vacuous.
- Full regression re-run 2026-11-01, all green:
  `validate-week-frequency (node): 16 passed, 0 failed`;
  `validate-action-trends (node): 15 passed, 0 failed`;
  `validate-progression-engine (node): 35 passed, 0 failed`;
  `validate-receipt (node): 37 passed, 0 failed`;
  `validate-rir-rpe (node): 103 passed, 0 failed`;
  `validate-start (node): 66 passed, 0 failed`;
  `validate-week-current (node): 59 passed, 0 failed`;
  `validate-muscle-receipt (node): 30 passed, 0 failed`;
  `validate-muscle-diagram (node): 36 passed, 0 failed`;
  `validate-scroll-restore (node): 26 passed, 0 failed`;
  `validate-video-embed (node): 32 passed, 0 failed`;
  `validate-plan-safe (bun): 226 passed, 0 failed`.
  Total: 681 checks, 0 failures. Privacy scan of the new/changed
  files: zero hits (validators use synthetic fixtures only; no real
  training data anywhere in this round's files).
- Standing disclosure (unchanged by this round): `getDashboard`'s
  viewer-less sync channel remains the owner's L0.1 exception of
  2026-10-17; W3.4 only added a read-only field behind the same
  gate and did not widen it.

## Conservative adjustment / recovery advisory (W3.5, added 2026-11-01)

Per-exercise stall detection with a deload hint, additive and
display-only — no schema change, no migration, no stored data
rewritten, and no plan, template or weight is ever changed by an
advisory. The judgement is the pure module
`server/src/deload-advisory.ts` (no imports), fed per exercise by
`selectDeloadSessions` — the THREE most recent sessions in the
same per-routine 20-workout window the W3.2 selectors read, with
each source workout's pain flags / session RPE and every set's
stored RIR. `getDashboard` additively returns `deload_advisory`
(weekly review, at the `progression_advice` consumption point)
and, only alongside a located receipt, `receipt_deload_advisory`
(the receipt workout itself plus its two most recent earlier
comparable sessions, same strictly-earlier same-routine window as
`loadReceiptAdvice`). Existing consumers （健康看板 sync) ignore
both fields; the forbidden response is unchanged.

The rule (publicly stated on every card): an advisory is raised
ONLY when both gates hold. Gate A — performance declined in TWO
consecutive steps across the three most recent sessions, judged
per metric: completion rate (completed / planned sets) OR total
volume (weight × reps over completed sets with both recorded,
converted into the output unit via LB_TO_KG with 0.5 rounding)
must walk strictly down across BOTH steps; metrics are never
mixed across steps, a flat step is not a decline, and a single
bad session never fires. Session metrics are real computations —
a session with no weighed completed set has a null volume (never
a guessed 0), and the best set ignores bodyweight (recorded 0),
exactly as W3.2/W3.3 judge loads. Gate B — at least one strain
signal on the most recent session: session RPE ≥ 9, any completed
working set with RIR ≤ 1, a non-empty painFlags list on the
source workout, or a low latest readiness score (< 2, the
H-LOAD-001 red band). This artifact stores NO readiness data:
`getDashboard` accepts an additive optional `readiness_score`
from a caller that has one, and when none is supplied the
readiness signal simply cannot fire — it is never defaulted or
invented.

Presentation: suggestion cards at exactly two points — the
completion receipt and the weekly review — and only for entries
the server marked suggested. Each card names the triggering
facts (which metric declined across which two steps, with the
three values oldest → latest; each session's date, completion
rate, volume and best set; the signal that fired, with its
number), the module's reason verbatim, and a conservative
suggestion (drop one weight step or one set, or take a recovery
day; with pain, the recovery day leads and the wording says to
stop and seek professional advice if it persists). Every card
carries ▼ + text + numbers, never colour alone, states the rule
and the display-only boundary in public wording, and offers
「确认采纳」 / 「忽略」: confirmation is an in-view acknowledgement
only (the pure `canRecordDeloadAdvisory` gate requires
suggested + requiresConfirmation + an explicit user confirm),
dismissal hides the card, and neither writes anything — the
W3.2 engine's decisions, the W1.2 rule and every existing export
and signature are untouched.

### A-class evidence (W3.5)

- `validate-deload-advisory.mjs` (new, node): evaluates the REAL
  module verbatim over synthetic data only — a behavioral suite
  of 26 assertions (fires via each of the four signals with the
  decline values carried oldest-first; gate A failures: single
  decline in either step, flat middle step, mixed-metric decline,
  improving performance, two sessions only, none; gate B
  failures: no signal, RPE 8, RIR 2, an uncompleted set's RIR 0,
  readiness exactly 2, a signal on an older session only; the
  single-bad-day case with every signal present; the
  confirmation gate in all three directions) plus metric
  computations (completion rate, volume with bodyweight adding
  0, best set ignoring 0 / unrecorded, kg→lb conversion before
  multiplying, null volume when nothing weighed), a volume-only
  decline, fourth-session exclusion, 3 selection checks against
  the real `selectDeloadSessions`, and 18 wiring checks (both
  dashboard fields, the optional readiness request field, the
  receipt loader's workout-id set grouping, both client display
  points, no plan-writing call inside the card) — 36 checks
  total, all passing.
- Mutation sensitivity, actually executed: 3 mutants of the
  module source (two-decline gate weakened to one decline;
  signal gate forced true; user-confirmation gate forced true)
  each flip their corresponding cases (3 / 8 / 1 suite
  assertions), proving the suite is not vacuous.
- Live spot-check on the sandbox copy of the data (read-only
  `getDashboard` invocations): per-session volumes and best sets
  of the weekly advisories were hand-verified against the stored
  sets they derive from and matched; the receipt path returned
  the same three sessions per exercise as the weekly path (an
  initial grouping bug there — sets keyed by set id instead of
  workout id — was caught by this check, fixed, and locked by a
  wiring assertion); with a caller-supplied readiness score of 1
  exactly one exercise whose volume walked down across both
  steps was suggested, and bodyweight-only exercises reported
  null volumes and no suggestion. The actual values are
  deliberately NOT recorded here — validators use synthetic
  fixtures only; privacy scan of the new/changed files: zero
  hits.
- Full regression re-run 2026-11-01, all green:
  `validate-deload-advisory (node): 36 passed, 0 failed`;
  `validate-week-frequency (node): 16 passed, 0 failed`;
  `validate-action-trends (node): 15 passed, 0 failed`;
  `validate-progression-engine (node): 35 passed, 0 failed`;
  `validate-receipt (node): 37 passed, 0 failed`;
  `validate-rir-rpe (node): 103 passed, 0 failed`;
  `validate-start (node): 66 passed, 0 failed`;
  `validate-week-current (node): 59 passed, 0 failed`;
  `validate-muscle-receipt (node): 30 passed, 0 failed`;
  `validate-muscle-diagram (node): 36 passed, 0 failed`;
  `validate-scroll-restore (node): 26 passed, 0 failed`;
  `validate-video-embed (node): 32 passed, 0 failed`;
  `validate-plan-safe (bun): 226 passed, 0 failed`.
  Total: 717 checks, 0 failures.
- Standing disclosure (unchanged by this round): `getDashboard`'s
  viewer-less sync channel remains the owner's L0.1 exception of
  2026-10-17; W3.5 only added read-only fields behind the same
  gate (plus the optional caller-supplied readiness input) and
  did not widen it.

## Plate calculator + warmup set generator (W5.2, added 2026-11-01)

Client-only feature inside the active workout's exercise card —
no schema change, no migration, no server change, no new write
channel. All plate/warmup logic lives in the pure module
`client/src/plate-warmup.ts` (NO imports, exported for repo-side
validation by `validate-plate-warmup.mjs`): `calcPlateCombo`,
`generateWarmupSets`, `loadableWeight`, `PLATE_LIBRARY`,
`BAR_WEIGHT_PRESETS`, `DEFAULT_BAR_WEIGHT`, `WARMUP_PRESETS`,
`formatPlateWeight`, `formatPlatesPerSide`.

Plate math (single source of truth for the calculator and the
warmup generator): plate libraries lb [45, 35, 25, 10, 5, 2.5] /
kg [25, 20, 15, 10, 5, 2.5, 1.25]; default bar 45 lb / 20 kg with
presets 35/45 lb and 15/20 kg plus a free numeric override;
per-side load = (target − bar) / 2 filled greedily largest-first
on integer hundredths (never overshoots). A target that cannot be
loaded exactly yields the closest loadable weight AT OR BELOW it
with `exact: false`, and the UI labels it verbatim
「最接近的可配重量 X（目标 Y 配不出来）」 with a — symbol (✓ for
exact) — never colour alone, never presented as exact.

Warmup presets: 标准 (50%×8, 70%×5, 85%×3), 少组 (60%×5, 80%×3),
轻量多组 (40%×8, 55%×5, 70%×3, 85%×2). Each warmup weight is the
raw percentage weight run through the same greedy fill (floored
to a loadable weight, never below the empty bar), and the panel
says so in public wording. The target input defaults to the W3.2
engine's `suggested_weight` from `progression_advice` (converted
into the workout unit with the existing `convertWeightValue`),
else the last comparable performance weight (`previousByExercise`),
else empty for manual entry — the label under the field names
which source seeded it.

One-tap insertion （一键加入热身组） — REMOVED 2026-11-01,
W-WARMUP-WRITE-001 (P0). The W5.2 implementation described in
earlier revisions appended N rows via `addSet` and then rewrote
every row of the exercise via `updateSet` so the stored sequence
read [warmup…, original sets…]. An independent reproduction
(injected failure on the 3rd update) showed the non-atomic shift
overwrites completed working sets (100×8 / RIR 2 / completed)
into incomplete warmups with no recovery from the error path —
recorded performance was lost. The entire prepend write path
(`handleAddWarmup` → `onAddWarmupSets` → `handleAddWarmupSets`)
has been removed from `client/src/App.tsx`: `PlateWarmupTool`
no longer receives a write callback, renders no add button, and
shows an explicit disabled notice at the former write entry
explaining the data-safety reason. The read-only calculator and
preview (target input, bar weight + presets, plate library,
warmup presets, warmup-set preview list) are unchanged and fully
usable. The warmup marker （热身组 chip + aria label) display
logic (`warmupSetIds.has(set.id)` in ExerciseBlock / SetRow) is
kept unchanged — only its writer is gone. No production records
were scanned, inferred, corrected or deleted in this fix. A
future re-introduction must use independent warmup identity
with atomic / idempotent writes that never move or rewrite an
existing working set's identity / weight / reps / RIR /
completed, and must be lossless under k-th-step failure, retry,
double-click, concurrency, completed sets and dirty drafts.

Standing disclosure (unchanged by this round): `getDashboard`'s
viewer-less sync channel remains the owner's L0.1 exception of
2026-10-17; W5.2 added no read or write channel at all.
- Validation evidence (2026-11-01): `validate-plate-warmup.mjs`
  (new this round) loads the production module verbatim — 23
  production assertions green (libraries/bars, greedy fills lb+kg,
  preset + custom bars, not-exact fallback, at/below-bar, all
  three presets, calculator-caliber warmup rounding, formatting)
  plus 3 mutation runs (greedy order deleted, closest-fallback
  deleted, loadable rounding deleted), each flipping ≥1 asserted
  result as required — 27 passed, 0 failed total. Existing
  regression all green (node suite 491 checks across 12 files +
  bun plan-safe 226) for 744 checks, 0 failures. Build audit
  passed (no console errors, no mobile overflow, security review
  clean). The in-workout panel could not be probe-driven in the
  audit sandbox: that environment carries no owner write identity
  (startWorkout returns forbidden there — the same structural
  limit recorded for earlier rounds under the owner's B-class
  acceptance rule), so panel behaviour rests on the build audit,
  the pure-function/mutation validation, and source wiring review;
  the owner confirms on open. Privacy scan of new/changed files:
  synthetic weights only, zero hits.

## Muscle-group weekly sets + recovery heatmap (W5.1, added 2026-11-01)

History-view section 「肌群恢复热力图」: per muscle group, the
completed sets of the last 7 calendar days and the whole calendar
days since the group was last trained. All aggregation lives in
the new pure server module `server/src/muscle-heatmap.ts` (NO
imports, exported for repo-side validation): `buildMuscleHeatmap`,
`muscleHeatmapWindow`, `MUSCLE_MAP`, `MUSCLE_MAP_VERSION`,
`MUSCLE_GROUPS`, `MUSCLE_HEATMAP_VERSION`. The client only
renders the server's figures.

One mapping, never two: the module carries the SAME exercise ->
primary/secondary muscle-group map as the client's MUSCLE_MAP
(MUSCLE-MAP.md map_version 1, 31 keys incl. lateral-lunge) — the
map the guide's muscle diagram paints from and the completion
receipt's muscle facts use. It is duplicated server-side only
because the module must stay import-free for verbatim
validation; `validate-muscle-heatmap.mjs` asserts the two copies
are entry-for-entry identical (and the versions equal), so they
cannot silently drift. The full table is owner-visible in the
history view (expandable 「动作 → 肌群映射表」, rendered from the
additive `muscle_map` / `muscle_map_version` dashboard fields);
correcting the map remains a code change — W5.1 added NO write
entry for it.

Caliber (stated verbatim on the page): the window is the last 7
natural days in the America/Los_Angeles frame, today included,
bucketed by each workout's completion calendar day; set counts
include COMPLETED sets only, inside completed workouts; an
exercise's completed sets count under EACH of its groups —
primary sets under primary groups, synergist （协同） sets under
secondary groups (the H4.6 duplicate-attribution rule, so
per-group counts never sum to a whole-body total);
days-since-last-trained counts whole calendar days to the most
recent day the group received any completed set (primary or
secondary) over the FULL completed history — the loader
deliberately reads without a date cutoff so the figure stays
honest for long-untrained groups; never-trained groups report
null date/days, never a fabricated figure. Facts only: NO
recovery percentage and NO recovery score exist anywhere in the
module, the wire shape, or the UI.

Presentation follows the colour-weak rule: each cell's state is
a symbol + text + numbers (● 已练 / ○ 未练 / — 从未训练， plus
primary/synergist set counts and the days figure); the tint step
and bar length only restate the printed set count. The mapping
table's disclosure control is ≥44px. No schema change, no
migration: `muscle_heatmap` / `muscle_map` /
`muscle_map_version` are additive optional fields on
getDashboard's response, behind the same owner / L0.1
sync-channel read gate; no existing export or signature changed
(W3.1–W5.2 intact) and no channel was widened.

- Validation evidence (2026-11-01): `validate-muscle-heatmap.mjs`
  (new this round) loads the production module verbatim — the
  20-assertion behavioral suite green (window bounds incl. the
  23:59-out / 00:00-in LA-midnight boundary and a DST fall-back
  window, completed-only counting, primary + synergist
  attribution, most-recent-day wins across roles, never-trained
  nulls, unmapped listed once and zero-completed unmapped
  suppressed, exactly-seven-fact-fields shape), map parity
  (31 keys, entry-for-entry identical to the client map, group
  union = 19) and wiring checks — 22 top-level checks passed,
  0 failed; plus 3 mutation runs (synergist attribution deleted
  → 4 assertions flipped; 7-day window lower bound deleted → 4
  flipped; completed-only filter deleted → 5 flipped), each
  required to flip ≥1 assertion. Existing regression all green:
  node suite 540 checks across 14 files (incl. the new one) +
  bun plan-safe 226 + client/server typecheck clean = 766
  checks, 0 failures. Privacy scan of new/changed files:
  synthetic data only, zero hits.

## Guided flow — W-TRAIN-FLOW-001 (2026-11-01)

Client-presentation rework only: no schema change, no migration,
no server action changed, no stored data rewritten, and no new
external source. The default path is now 今天的计划 → 准备热身 →
当前这一组 → 休息 → 下一组 → 结束训练.

- Home: the one primary action is 「按计划开始」 for the routine
  the real `getPlan` schedule assigns to today (Monday-indexed
  `todayScheduleIndex`, the same frame ThisWeekSection uses). A
  swim / rest day renders as scheduled with no substituted strength
  session; a missing plan renders an honest 计划还没读出来 state
  with retry, and a failed read keeps the last good plan labelled
  未经本次核实 (the W-PLAN-SAFE-001 read_error behaviour is
  unchanged). Other training days sit under 「换个训练」; the week
  schedule, weekly review, history / trends / week frequency,
  muscle heatmap and the plan editor sit behind labelled secondary
  `<details>` entries. An active workout still takes over the
  whole screen via `App` (继续训练 is the ActiveWorkout view
  itself), as before.
- Warmup: `warmupStepsFor` splits the EXISTING `ROUTINE_META`
  warmup text on "·" — movements, durations and set/rep counts are
  the original text, unchanged (e.g. push still ends with
  空杆卧推 2×12 as one step). Steps are preparation only: they are
  never workout sets, never enter the formal set denominator, and
  are never written through any set write path — the removed
  W-WARMUP-WRITE-001 prepend writer stays removed. The three
  percentage presets remain only inside the 「调整/训练工具」
  `PlateWarmupTool` (read-only as shipped in W5.2's fix).
- Warmup progress is session-local by design (sessionStorage key
  `space6-guided-warmup:<workoutId>`, guarded like the W2.2 scroll
  storage): it has no server identity and is never presented as
  recorded. A reload mid-warmup lands on an explicit
  warmup-recovery choice （已热身 / 继续 / 重新）; a workout with
  any saved completed set resumes directly in the work phase from
  the server record, so formal-set recovery never depends on the
  local warmup state.
- Guided set card: a second view onto the SAME per-set save
  machine the plan table edits — `SetSaveHandle` gained
  `getDraft` / `applyDraft` / `completeAndFlush`, all delegating
  to the row's existing queue, so dirty drafts, handle
  registration and the finish gate's protections are shared, not
  duplicated. 「完成这组」 submits the set id with the visible
  draft values through `completeAndFlush`; only a confirmed save
  advances and (under the existing auto setting) starts the rest
  countdown. A blocked save (completed with no reps) or a failed
  save stays on the set with input kept and 「未保存，重试」
  offered; saving locks the button against double submits.
  Prefill values are the server startWorkout prefill as stored
  (labelled 按上次表现预填（含渐进建议）); an empty first record
  asks for the actual weight/reps once — no 0 and no target-range
  value is ever written as an actual. Timed targets （秒） take a
  seconds value in the reps field, per the plan's existing
  modelling; per-side movements are labelled 左右两侧各做一遍.
  Plate text appears only for the four barbell keys
  (`BARBELL_EXERCISE_KEYS`) via the existing `calcPlateCombo`
  with the default bar; dumbbell keys are labelled 单只； all
  other movements get no plate math.
- Rest screen: shows the existing RestTimerPanel countdown (or,
  with auto off / timer skipped, a manual start with duration
  choices and the auto toggle) plus the next set preview; the
  primary 「开始下一组」 ends rest early without touching any
  completion record, and a finished countdown only reads
  可以开始 — nothing auto-starts or auto-completes a set.
- 本次计划： the full exercise stack stays MOUNTED inside a
  collapsed `<details>` (SetRows never unmount for the guided
  card, so save/finish protection is intact); tapping a card head
  also points the guided flow at that exercise's first open set.
  Skipping in the guided flow records nothing — the set stays
  incomplete, labelled 已跳过（未完成）, and can still be done
  from the plan table. RIR lives in the guided card's optional
  tools and rides the row's existing autosave; the session
  RPE / pain / notes panel and both finish paths are unchanged.
- Regression (2026-11-01, after this rework): full validator
  suite green — validate-start 66, validate-rir-rpe 103,
  validate-receipt 37, validate-scroll-restore 26,
  validate-plate-warmup 27, validate-video-embed 32,
  validate-week-current 59, validate-progression-engine 35,
  validate-action-trends 15, validate-week-frequency 16,
  validate-deload-advisory 36, validate-muscle-diagram 36,
  validate-muscle-heatmap 22, validate-muscle-receipt 30,
  validate-plan-safe (bun) 226 — 766 checks, 0 failures, plus a
  clean typecheck build.
- Verification addendum (2026-11-01, scheduled re-dispatch of the
  same brief): the guided flow was re-audited rule by rule against
  the 7 default-path rules and found fully in place — no product
  code changed. The four flow validators that previously lived
  only in the repo mirror now also live in this tree and pass
  against it: validate-autosave 69, validate-finish 98,
  validate-rest-timer 48, validate-warmup-kind 23. A new
  `validate-guided-flow.mjs` (34 checks) covers the brief's
  acceptance scenarios directly: the real `warmupStepsFor` over
  the real `ROUTINE_META` (exact step arrays for all five
  routines, re-join equals the original text, 空杆卧推 2×12 stays
  one prep step), save-then-advance ordering and the
  double-submit lock in `handleGuidedComplete`, empty-reps
  blocking (a target range is never stored as an actual), skip
  writing nothing, barbell-only plate text with the 单只 dumbbell
  label, timed/per-side modelling, the rest screen's no-auto-start
  rule and early exit, server-fact resume, warmup/formal progress
  separation, and ≥44px guided targets — with 2 mutation runs
  (split-character corruption, save/advance reorder) each proven
  to flip their check. Full tree regression after the addendum:
  21 validator scripts, 1,064 checks, 0 failures; privacy scan of
  the added files: zero hits (synthetic fixtures only).

## Body measurements + trends (W5.3, added 2026-11-01)

- Source: owner-entered ONLY — the `saveBodyMeasurement` action (strictly owner-gated via the existing `isOwner`, same as every write in this artifact; the L0.1 sync-channel exception is unchanged and covers only `getDashboard`'s read). No external source, no import, no device sync. Stored in the new additive table `body_measurements` (migration 0010; unique index on `measured_at`).
- Shape: one row per America/Los_Angeles calendar date (`measured_at` YYYY-MM-DD text). `body_weight` is required and stored with its own `weight_unit` (lb/kg, the workout_sets unit口径）; `waist` / `chest` / `hips` / `arm` / `thigh` are circumferences in cm, all optional — NULL means "not recorded that day" and is never guessed, filled, carried forward, or interpolated anywhere.
- Write semantics: same-day upsert — saving a date overwrites that date's row only and never touches other dates; future dates are rejected. The entry form prefills from the stored row of the picked date so an overwrite edits what is actually stored.
- Read: `getDashboard` additively returns `body_measurements` (the raw stored rows of the last 90 days, exactly as stored) and `body_trends` (the date-aligned comparison series from the pure `buildBodyTrends` in `server/src/body-trends.ts`, recomputed per read, never persisted). Each point carries its recorded values verbatim (weight converted into the display unit — the most recent measurement's unit, else the most recent workout's, else lb — with the standing LB_TO_KG / 0.5-rounding convention) plus the volume and best working-set volume of its Monday-start week, aggregated from workout records ONLY; the two data kinds never mix. Existing consumers （健康看板 sync) ignore both fields; the forbidden response carries neither.
- Display: the history view's 「围度与体重趋势」 section shows three stacked panels sharing one date axis (weight line / per-circumference lines split at missing values so gaps stay empty / weekly training bars + best-set line), a symbol + line-style + latest-value legend, and a full data table (— for unrecorded). The section publicly states its口径： manual records only, trends display only, no weight-loss or health conclusion is computed or shown anywhere. Empty state: 「尚未记录围度与体重」.
- Validation: `validate-body-trends.mjs` runs the real production module over synthetic data only (null preservation, cross-date Monday alignment, training/manual non-mixing both directions, unit conversion, last-wins duplicate, exact key sets proving no conclusion field) with 4 source mutations each proven to break the suite; full regression after this slice: all 16 validators green (validate-plan-safe's migration-sequence expectation extended 0001..0009 → 0001..0010 for the new additive migration, per its own contiguity invariant).

## Readiness tip from 健康看板 (W4.2, added 2026-11-02)

- Scope: the start page shows a read-only 「恢复提示」区 carrying 健康看板 (space-4)'s H2.1 readiness advice. Display only — the tip never feeds the plan, a weight, a set, a completion state, an auto prefill, or a progression verdict. The executable red line is `canReadinessTipModifyPlan()` in `server/src/readiness-tip.ts`, pinned false and mutation-tested.
- Source & plumbing: space-4's `getDashboard.readinessAdvice` is the ONLY source; nothing is recomputed in 训练记录. A derived sync task (`READINESS_TIP_SYNC_PROMPT` in `server/src/actions.ts`) reads space-4's published getDashboard, takes readinessAdvice verbatim, stamps the read-start instant (L1-RACE-001 version contract — never the finish instant), and calls `saveReadinessTip` exactly once after a successful read. `forbidden: true` counts as a failed read, never as an empty source: the last good tip is kept, nothing is overwritten.
- Storage: additive migration 0011 creates `readiness_tip_cache` (single row id = 1: payload JSON, source_read_started_at version). `persistReadinessTip` applies the atomic compare-and-write: newer read-started-at wins; same instant + identical payload = duplicate; same instant + different payload = conflict (first writer wins); older instant = ignored. `getDashboard` additively returns `readiness_tip` (null when never synced); the start page then shows its honest data-insufficient state. The L0.1 sync-channel exception is unchanged — the save callback rides the existing owner-or-sync-channel gate, and human-facing reads stay strictly owner-only.
- Contract validation: `validateReadinessAdvice` mirrors the H2.1 contract (closed tier set; label/symbol/level/headline pinned to the tier meta; score/signalCount null-or-number; reasons/missingSignals arrays). A contract-violating payload is rejected at save time; `buildReadinessTip` maps missing/invalid input to the 数据不足 tip with null score/signal counts — never 0-filled, never invented.
- Display: start page `ReadinessTipPanel` renders tier symbol + label + level (第 N 档）, headline, the first evidence sentence, and a meta line (status / score / signal count / confidence, each honestly — / 暂无 when null). The ONLY control is a 44px 「重新同步」 button (owner only) that spawns a fresh sync task; the client polls the dashboard on a persistent-state completion signal (cached readStartedAt advancing past the tap instant) with a ~2 min timeout, never a fixed-duration pretense.
- Validation: `validate-readiness-tip.mjs` runs the real production module (pure-function extraction) over synthetic data only — tier meta pinning, verbatim pass-through, missing/invalid → 数据不足 with null (not 0) score/signalCount, canReadinessTipModifyPlan pinned false, version-decision matrix (apply/duplicate/ignore incl. NaN guards), save-wiring source checks (compare-and-write SQL, read-only gate, no plan/workout/set writes in the save path) — with 3 real mutations each proven to flip the suite. Full regression after this slice: all validators green; validate-plan-safe's migration-sequence expectation extended 0001..0010 → 0001..0011.
- Honest limitation: the cross-artifact sync task itself cannot be executed end-to-end from the sandbox action channel (the derived task runs outside it); the wiring is covered by source assertions + the pure-module suite + type checks, and the start page honestly shows the data-insufficient state until the first sync lands.

## Plan template versioning (W4.1, added 2026-11-02)

The owner edits the training plan (training-day schedule, exercise
add/delete/reorder, set counts, target rep ranges, per-exercise unit
lb/kg, per-exercise default rest seconds 15–600) through the plan
editor; every save creates a new template version:

- `plan_versions` registers one row per version (1, 2, 3, … with the
  save instant). The live `plan_exercises` / `plan_schedule` rows are
  stamped with the current version.
- Before the live tables are replaced, the outgoing rows are cloned
  verbatim into the read-only `plan_exercise_history` /
  `plan_schedule_history` tables stamped with the old version — all
  in ONE atomic `db.batch`, so a version is never half-archived.
  History tables are append-only; no later save edits them.
- New sessions bind the template version at creation
  (`workouts.plan_version`); every created `workout_sets` row
  snapshots the exercise name / target reps / rest seconds as they
  were then. History and receipts render from the session's own
  snapshot and are never rewritten by a new template.
- The rest timer adopts the exercise's snapshotted default rest when
  a set completes (null snapshot keeps the timer's own default).
- Migration 0012 is purely additive (3 new tables + 5 new columns);
  existing rows default to version 1 / unit 'lb' / null rest, and a
  backfill registers version 1 for databases that already hold a
  plan. Edit entry stays owner-only; non-owner writes are forbidden.

## OpenGym 参考研究 + 计划肌群覆盖 (W6.1, added 2026-11-03)

Research-only borrowing of design ideas and information
architecture from OpenGym (https://github.com/DuarteSantos8/openGym —
self-hosted gym & body-weight tracker, AGPL-3.0). NO OpenGym code,
text, exercise data or media was copied: the AGPL-3.0 boundary in
the brief is honoured by borrowing ideas only, re-implemented from
scratch in this artifact's own style. Sources read for this round
(2026-11-03): the project's README as mirrored verbatim at
https://gitea.com/DuarteSantos/openGym (Features → Planning /
Training / Progress; "How it works" — training logic in pure
functions under `frontend/src/lib/`), plus two independent
write-ups read for cross-checking counts and framing:
https://frontiernow.dev/en/github/opengym/ and
https://runany.dev/blog/opengym/. Where the sources disagree
(exercise-library size: README "over 5,600 exercises" vs the
1,324 animated-exercise figure in the write-ups) both figures are
recorded and neither is relied on.

### (1) Research conclusions — four dimensions, each with its source position

- Plan arrangement / routine structure (README, Features →
  Planning): one routine per weekday over a searchable exercise
  library; four starter plans (Push/Pull/Legs, Upper/Lower, Full
  Body, 5×5) load as ordinary editable routines; a session can be
  moved to another day without touching the weekly plan; week
  start is Monday or Sunday by choice; as an alternative to
  weekdays, a ROTATION (A, B, C, A, …) where the next session is
  simply the next undone one; supersets, warm-up sets, drop sets,
  rest-pause, timed exercises, cardio by time/speed, per-exercise
  rest and planned deloads are all plan-level concepts; custom
  exercises carry the user's own photo/GIF/video.
- Progression rules (README, Features → Progress; Frontier Now
  summary): rules attach per routine or per exercise — linear,
  Greyskull LP, double progression through a visible rep range,
  triple progression (reps, then sets, then load), or adding
  time; EACH TARGET EXPLAINS WHY IT IS THAT NUMBER; missed reps
  never add load; stalls trigger a deload; alongside sit an
  estimated-1RM curve and Structural Balance ratios (Poliquin,
  Thibaudeau, ATG).
- Muscle training / fatigue / detraining map (README, Features →
  Progress; runany.dev TL;DR): ONE muscle map in THREE modes —
  where your volume went, what is still recovering, and what has
  gone untrained — the trained / fatigued / detrained separation
  is a derived value computed from recent history, meant to answer
  "what should I train today".
- Exercise-library organisation (README, Features → Planning;
  Frontier Now): a large library (5,600+ entries per README;
  1,324 with animated demos per the write-ups — see the
  disagreement note above), each entry with an animated demo,
  SEARCHABLE and BROWSABLE BY MUSCLE ON A BODY MAP, FILTERABLE BY
  THE EQUIPMENT THE USER OWNS; user-built custom exercises are
  first-class entries.

### (2) Borrowable points, ranked by value to the existing plan × change cost

1. Muscle map's third mode applied to the PLAN — a per-muscle
   "what does this plan not cover" view computed from the current
   templates + schedule. Borrow: the mode separation (volume /
   recovering / untrained) as information architecture, at plan
   level. Do NOT borrow: any recovery/fatigue score — W5.1's
   facts-only caliber stands. → IMPLEMENTED this round (below).
2. Progression targets that explain themselves, per exercise.
   Borrow: the explainability principle — already half-present
   (W3.2 reasons). Do NOT borrow: the rule-type system (linear /
   Greyskull / double / triple as selectable per-exercise rules)
   — that replaces the single W3.2 engine and its口径， a
   structural change; NOT done, left for a later round to decide.
3. Rotation scheduling (A, B, C, next-undone) as an alternative
   to weekday assignment. Borrow: the concept for travel /
   irregular weeks. Do NOT borrow now: it rewrites the
   plan_schedule weekday model (W4.1 versioning included) — a
   structural change; NOT done, left for a later round to decide.
4. Move-a-session-to-another-day without touching the weekly
   plan. Borrow: the one-off override idea. Do NOT borrow now:
   it needs a new override record + startWorkout resolution
   rules — a schema/behaviour change beyond a pure-additive step.
5. Starter plans loading as ordinary editable routines. Borrow:
   nothing needed — this artifact's seeded templates (W4.1 v1)
   already ARE ordinary editable routines; no change.
6. Equipment filter + body-map browsing for the exercise
   library. Borrow: the filter-by-what-you-own idea if the plan
   ever grows a library picker. Do NOT borrow: the library
   itself (5,600+ entries, animated media with disputed
   ownership per Frontier Now) and any of its data — the plan
   here is a fixed, owner-curated 31-key set with verified demos.
7. Supersets / drop sets / rest-pause as plan-level set kinds.
   Borrow: nothing this round. Do NOT borrow now: set-kind
   modelling touches workout_sets semantics and the guided flow
   — a structural change; NOT done, left for a later round to
   decide.

### (3) The shipped step — planned weekly muscle-group coverage （计划肌群覆盖）

Rank 1, purely additive: no schema change, no migration, no plan
structure change, no existing export or signature changed, the
W3.2 progression engine and every existing formula/口径 untouched.
All computation lives in the new pure server module
`server/src/plan-coverage.ts` (NO imports, all logic exported for
validation): `buildPlanCoverage`, `PLAN_COVERAGE_VERSION` (= 1).
`getPlan` additively returns `plan_coverage`, computed inside the
handler from the SAME version-bracketed templates + schedule rows
the response itself returns (weekly sessions per routine = the
count of that code's schedule rows), with the ONE shared
`MUSCLE_MAP` / `MUSCLE_GROUPS` from `server/src/muscle-heatmap.ts`
passed into the builder — the module carries no second copy of
the map, so it can never drift from the guide diagram / receipt /
W5.1 heatmap map. The forbidden and read_error responses omit the
field, exactly like the plan body; `getPlan` stays strictly
owner-only (the L0.1 exception is unchanged and not widened).

Caliber (stated verbatim on the page): an exercise's planned
weekly sets = template sets × its routine's weekly sessions;
those sets count under EACH of its muscle groups — planned
primary sets under primary groups, synergist （协同） sets under
secondary groups (the standing duplicate-attribution rule, so
per-group planned sets never sum to a whole-body total); the
coverage state restates the counts (primary > 0 → 有主要动作；
secondary only → 仅协同带到； nothing → 未安排）; a routine the
schedule never places contributes nothing at all; an unmapped
contributing exercise is listed once under 尚无映射 and never
guessed into a group; groups the map names beyond the caller's
list are appended, never dropped. Plan facts only: the module
reads NO workout history and computes NO recovery / fatigue /
detraining judgement — it is the plan-level counterpart of
W5.1's history heatmap, and the section changes nothing (editing
stays in the plan editor).

Presentation (start page, 计划覆盖 details block — its summary
is the existing ≥44px `.home-details` control): every row is
symbol + text label + numbers (✓ 有主要动作 / ◐ 仅协同带到 /
○ 未安排， plus planned total / primary / synergist sets and the
contributing exercise names), never colour alone; a closing line
names the uncovered groups with their count from the server
(`uncovered_count`). The client renders the server figures only
and computes no coverage of its own.

### A-class evidence (W6.1)

- `validate-plan-coverage.mjs` (new, node): evaluates the REAL
  plan-coverage module verbatim over synthetic data only — a
  behavioral suite of 13 assertions (weekly multiplication,
  primary + synergist attribution, secondary-only state,
  unscheduled-routine zero contribution incl. no exercise names,
  map-only group appended, uncovered count, unmapped listed once,
  exact seven-field fact shape, duplicate-entry summing with the
  name listed once, empty plan, zero-set exercise suppressed)
  plus module checks (import-free, version 1, no copied map) and
  9 wiring checks — 19 checks total, all passing.
- Mutation sensitivity, actually executed: 3 mutants of the
  module source (weekly-sessions multiplication deleted;
  synergist attribution deleted; primary-state threshold 0 → 999)
  each make the behavioral suite fail (6 / 2 / 4 assertions),
  proving the suite is not vacuous.
- Full regression re-run 2026-11-03, all green: 24 validator
  scripts, 1,151 checks, 0 failures (validate-plan-coverage 19,
  validate-plan-safe (bun) 226, validate-plan-versioning (bun)
  34, and all 21 earlier suites unchanged and passing). Privacy
  scan of the new/changed files: zero hits (validators use
  synthetic fixtures only; no real training data anywhere in
  this round's files).
- Standing disclosure (unchanged by this round): `getDashboard`'s
  viewer-less sync channel remains the owner's L0.1 exception of
  2026-10-17; W6.1 added one read-only computed field behind
  `getPlan`'s existing strict owner-only gate and did not widen
  any channel.

## Home B lateral-lunge swap executed (W-HOMEB-002, effective 2026-11-16)

- What changed: the Home B (`home_snowboard`) bench-step-up slot was
  replaced by the lateral-lunge series at equal volume, on the
  owner-decided automatic schedule (window opened 2026-11-16).
- Before / after (stored plan, migration 0013):
  - Before: `bench-step-up` / Bench 登阶 / 2 sets / target `10`,
    third slot of `home_snowboard`.
  - After: `lateral-lunge` / 侧向弓步 / 2 sets / target `10 每侧`,
    same slot position. The other 7 exercises are untouched;
    wall-sit stays 3 sets / `45秒`. Home B remains 8 exercises,
    20 sets, ~25 minutes; taper rule (no Home B in the trip week)
    unchanged; all other routines and daily micro-routine items
    unchanged.
- Day-2 schedule note before / after:
  - Before (post-0008): `在家 B · 单板 25 分钟，与腿日隔 48 小时以上；【2026-11-16 起至出行前】Bench 登阶换侧向弓步（侧向弓步→脉冲弓步渐进，等量 2 组），出行周停练`
  - After: `在家 B · 单板 25 分钟，与腿日隔 48 小时以上；侧向弓步已替换 Bench 登阶（2026-11-16 起生效，侧向弓步→脉冲弓步渐进，等量 2 组），出行周停练`
  - `DEFAULT_PLAN_TEMPLATES` and `DEFAULT_PLAN_SCHEDULE` in
    `server/src/actions.ts` match the stored rows.
- Progression (per the existing lateral-lunge guide, text-only, no
  demo image or video): three weeks, bodyweight lateral lunge in
  week 1 → 1–2 small pulses at the bottom in week 2 → pulse lunge
  dominant in week 3. No jumping variant.
- Versioning: content migration, same precedent as 0007/0008 — it
  rewrites the live `plan_exercises` / `plan_schedule` rows directly
  and creates no `plan_versions` row and no history rows; affected
  rows keep their current `plan_version`. Past sessions keep
  rendering from their own `workout_sets` snapshots, so history is
  untouched. Both 0013 statements are guarded by exact-match
  predicates (routine + exercise_key; day_index + routine_code +
  exact old note), so a re-run or an already-manually-swapped plan
  changes zero rows.
- Verification (this round, repo-side, real runs on synthetic data
  only): `0013` semantics checked with node:sqlite — apply
  0001..0012, seed the pre-swap stored plan, apply 0013, assert
  lateral-lunge 2 sets / '10 每侧', no bench-step-up, wall-sit
  3 sets, 8 rows / 20 sets, day-2 note byte-exact, re-run changes
  0 rows — PASS. Regression sweep (modified vs pristine
  pre-change copy, same VM): validate-plan-safe 218 passed /
  8 failed with an identical fail set in the pristine copy
  (C4 x2, PM-b x2, E3 x4 — concurrency timing under this VM's
  bun 1.4.4; the migration-sequence check passes 0001..0013);
  validate-plan-versioning 38/0, validate-plan-coverage 19/0,
  validate-d1 36/36 (node), and all 21 other validators identical
  between copies with 0 failures. Privacy scan of the new/changed
  files: zero hits. The artifact-side storage read-back (builder):
  pre-swap audit confirmed bench-step-up present and no
  lateral-lunge plan row; post-swap audit shows 侧向弓步 2 组 /
  weekly 1x and 靠墙静蹲 3 组, with bench-step-up remaining only
  as a muscle-map directory entry (not a plan member).
- Standing gaps (not hidden): (1) the platform v27–v29 upgrades
  the builder applied in the same build — in particular the v29
  FIELDS change to `App.tsx` inputs — live only in the artifact;
  the handoff carried no verbatim diff, so they are NOT reinfused
  here and remain repo/artifact drift to reconcile later.
  (2) `bun.lock` changed in the artifact build; not reinfused.
  (3) The artifact's `DATA-PLAN.md` is ahead of this repo copy
  (builder cited lines 1248→1300; this file is shorter) — known
  online/repo drift, same category as H-SYNC-DIVERGE-001.
  (4) Owner-eyes confirmation is still the final bar: the audit
  sandbox is not the owner, so the owner opening the plan editor
  is the last check.

## L0.3 / L0.5 privacy boundary — repository copy (2026-12-10)

Backport of the online space-6 L0.3/L0.5 change, adapted to this
repository slice under the same contract for the actions that exist
here. Online-only actions are not reconstructed.

- **Repository action surface (13):** `getDashboard`,
  `startWorkout`, `updateSet`, `addSet`, `completeWorkout`,
  `discardWorkout`, `getPlan`, `updatePlan`,
  `resolvePlanConflict`, `saveBodyMeasurement`, `toggleDailyItem`,
  `saveReadinessTip`, `refreshReadinessTip`. The online artifact
  has 15; `updateScheduleMode` and `completeRotationStep`
  (2026-12-07 rotation scheduling) are online-only, were NOT
  backported, and remain repo/artifact drift, as does the online
  `shoulder` routine / retired-template handling (this copy's
  routineSchema has no `shoulder`, so those two online start throws
  have no counterpart here).
- **L0.3 audit result (repository gates, unchanged):** every
  handler already had its owner/sync gate before private DB access,
  spawn, or invalidation, so no gate or response contract was
  changed and no authorization was widened. In this copy the
  no-viewer sync semantics exist only on `getDashboard` and
  `saveReadinessTip`; `refreshReadinessTip` is strictly owner-only
  (`isOwner`) here — unlike the online copy — and stays that way.
  A present non-owner is refused on all 13, and no/null viewer is
  refused on the 11 strict actions, `refreshReadinessTip` included
  (zero spawn). Existing typed `forbidden: true` empty shapes are
  preserved and echo no caller field.
- **L0.5 changes:** a local action boundary preserves deliberate
  fixed `SafeActionError` categories (with no stack) and replaces
  every other handler exception with `操作失败，请稍后再试`
  (including an owner-call `refreshReadinessTip` spawn exception,
  which has no local catch here; its `task.ok === false` path keeps
  the existing fixed typed copy); the 10 fixed business throws in
  actions.ts became `SafeActionError`; startWorkout's unified
  cleanup no longer rethrows raw; plan/session validation and the
  client plan editor no longer echo caller routine/key/name/flag
  values (repository copy: unit copy stays `单位不合法`, client had
  five name echoes including unit and rest); pure trend invariant
  errors no longer include an exercise key or date; the SDK's
  automatic client failure notice maps only stable categories to
  fixed Chinese copy. Normal owner training/health display, plan
  content, formulas, schema, migrations, and UI structure are
  unchanged.
- **Evidence (run in a /tmp copy, synthetic fixtures only):**
  `validate-l0-privacy.mjs`, adapted to the 13-action repository
  list, executes the real handlers with synthetic effect counters
  and a fresh in-memory migrated database: 103 passed, 0 failed
  (35 unauthorized handler cases, authorized states for all 13
  actions, upstream sentinel failures for all 13 plus the typed
  refresh failure, source scans, and 4 mutation flips; the
  sync-gate mutation is exercised on `saveReadinessTip`, an
  actually sync-gated handler here). Of the 26 pre-existing
  validation scripts, 25 passed fully under node (997 checks,
  validate-finish 98 included); `validate-plan-safe.mjs` does not
  load under node in the /tmp install (SDK dist module resolution)
  and under bun gives 218 passed, 8 failed — byte-identical
  failures on the unmodified baseline, so pre-existing, not this
  change. Typecheck: client passes; server has 13 errors,
  identical (modulo line numbers) on the unmodified baseline —
  pre-existing, no new error introduced.
- **Limitations:** SDK request-schema validation runs before a
  handler, so the typed-forbidden matrix covers schema-valid direct
  calls; malformed sentinel requests were separately shown to
  produce sentinel-free schema issues and cannot run handler/DB
  code. No real sync, real identity session, or real training data
  was used. The /tmp install dropped the copied bun.lock (the local
  space-sdk tarball changed since the lock was written, integrity
  check failed); the repository lockfile was not touched.
