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

- Lateral lunge (`lateral-lunge`, added 2026-10-24, W-HOMEB-001): text-only guide prepared ahead of the dated Home B swap — from 2026-11-16 until the first snowboard trip it takes the `bench-step-up` slot at equal volume (2 sets), progressing bodyweight lateral lunge → pulse lunge over three weeks. No demo image, no generated imagery, no video link: no verified real demonstration was sourced for this movement, so it ships text cues only under the same accuracy rule as the 9 above. The stored plan itself is unchanged until the window opens — the swap exists only as the dated annotation appended to the day-2 (`home_snowboard`) schedule note by migration 0007, mirrored in `DEFAULT_PLAN_SCHEDULE`.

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

## Readiness recovery tip (W4.2, added 2026-11-02)

Read-only consumption of the health dashboard's (space-4) H2.1
readiness advice on the training start page — no new readiness
source, no recomputation here. Space-4 remains the only producer:
its pure buildReadinessAdvice (health-dashboard/server/src/
readiness-advice.ts) maps the day's readiness result to one of
four tiers (normal / reduced / recovery / insufficient; status
words 准备就绪·全力以赴 / 量力而行 / 恢复 / 数据不足) and
space-4's getDashboard carries it as the additive readinessAdvice
field with its trigger basis (reasons) and every missing signal
named. This artifact's pure module server/src/readiness-tip.ts
mirrors that H2.1 tier contract (meta + status-to-tier map,
verbatim) ONLY to validate a received advice against it:
buildReadinessTip passes a valid advice through exactly as
produced (tier, label, symbol, numeric level, headline, status,
score, confidence, signal count, reasons, missing signals; the
displayed trigger is the first reason verbatim) and rejects a
contract-violating copy whole — it never re-tiers a day from a
score, never sees readiness components, and never corrects a
received value into a different tier.

Sync channel (the standing internal action channel, same shape
as the strength sync in the other direction): refreshReadinessTip
(owner button on the start page, or the sync-channel gate)
spawns a task that reads space-4's getDashboard, records
readStartedAt BEFORE that read, and returns the advice verbatim
through saveReadinessTip exactly once; a forbidden response is a
failed read and saves nothing. saveReadinessTip (owner or
no-viewer internal channel — the same isOwnerOrSyncChannel gate
as getDashboard; it returns no data) validates the payload
against the H2.1 contract and stores it in the one-row cache
readiness_tip_snapshot (additive migration 0011; payload JSON
exactly as produced + the read-start version). Arbitration is
the pure decideReadinessTipSave: versions order by read-start,
an older read is ignored, an equal version is duplicate /
conflict (first writer stands), and a null advice (space-4 had
no usable readiness, or a status-period day — H4.4 gives no
advice there) NEVER overwrites the last good cache.
getDashboard additively returns readiness_tip on every
non-forbidden response — built from a caller-supplied
readiness_advice argument when the read carries one, otherwise
from the cache (re-validated on every read; a corrupt cache
reads as no advice). Callers that pass neither (the 健康看板
strength sync) receive the same fields as before plus this one
optional field, which they ignore.

Presentation (start page 恢复提示 section, above today's plan):
symbol + text label + numeric level + status word together
(never colour alone), the score / confidence / signal count
when recorded, the headline, the one-line trigger basis, and
every missing signal named. No advice (never synced, source
read failed) and the insufficient tier both show 数据不足 with
score / confidence / signal count left null — never 0-filled —
and the absence itself named as the missing item. The section's
only control re-syncs the advice itself (44px minimum touch);
the public note states the boundary: the tip never changes a
weight, a set count, a completion state, the startWorkout
prefill or a W3.2 progression suggestion (canReadinessTipModifyPlan
is false for every input; startWorkout and the engine never
reference the tip). L0.1 standing disclosure (unchanged): the
two new pipeline actions use the same owner-or-sync-channel
gate as the existing getDashboard read exception of 2026-10-17;
no browser-facing write widened — every workout / plan write
keeps its strict owner-only gate.

### A-class evidence (W4.2)

- validate-readiness-tip.mjs (new, node): evaluates the REAL
  readiness-tip module verbatim over synthetic data only — a
  behavioral suite of 62 assertions (all four tiers passing
  through verbatim with trigger = first reason and the input
  never mutated; honest absence for null / undefined with null
  measures and the absence named; twelve contract violations
  each rejected by the validator and fallen back to an
  insufficient tip with a null score, including tier/status and
  meta mismatches, a score on the insufficient tier, a missing
  score on a scored tier, an out-of-range score, a 状态期
  status and empty reasons; the read-only shape and modify gate
  on every outcome; six save-arbitration cases) plus H2.1
  constant checks, 3 real client-helper checks (a null score
  renders 暂无, never 0/10; the meta line carries symbol +
  label + level + status), and 19 wiring checks (dashboard
  field, sync-channel gate, cache-only save writes, sync prompt
  provenance rule, startWorkout / engine red lines, schema +
  migration, client section content / boundary wording / no
  training-writing call, 44px control) — 34 checks total, all
  passing.
- Mutation sensitivity, actually executed: 3 mutants of the
  module source (status-to-tier map swap 量力而行 reduced to
  recovery; the no-advice signal count 0-filled; the read-only
  modify gate forced true) each make the behavioral suite fail
  (5 / 14 / 6 assertions), proving the suite is not vacuous.
- Full regression re-run 2026-11-02, all green:
  validate-readiness-tip (node): 34 passed, 0 failed;
  validate-action-trends (node): 15 passed, 0 failed;
  validate-autosave (node): 69 passed, 0 failed;
  validate-body-trends (node): 26 passed, 0 failed;
  validate-deload-advisory (node): 36 passed, 0 failed;
  validate-finish (node): 98 passed, 0 failed;
  validate-guided-flow (node): 34 passed, 0 failed;
  validate-muscle-diagram (node): 36 passed, 0 failed;
  validate-muscle-heatmap (node): 22 passed, 0 failed;
  validate-muscle-receipt (node): 30 passed, 0 failed;
  validate-plate-warmup (node): 27 passed, 0 failed;
  validate-progression-engine (node): 35 passed, 0 failed;
  validate-receipt (node): 37 passed, 0 failed;
  validate-rest-timer (node): 48 passed, 0 failed;
  validate-rir-rpe (node): 103 passed, 0 failed;
  validate-scroll-restore (node): 26 passed, 0 failed;
  validate-start (node): 66 passed, 0 failed;
  validate-video-embed (node): 32 passed, 0 failed;
  validate-warmup-kind (node): 23 passed, 0 failed;
  validate-week-current (node): 59 passed, 0 failed;
  validate-week-frequency (node): 16 passed, 0 failed;
  validate-plan-safe (bun): 226 passed, 0 failed.
  Total: 1098 checks, 0 failures. One stale assertion fixed in
  this round (assertion only, no product code): validate-plan-safe's
  migration-sequence check expected the frozen 0001..0010 set; it
  now expects the contiguous 0001..0011 sequence, per its own
  stated invariant. Privacy scan of the new/changed files: zero
  hits (validators use synthetic fixtures only; no real readiness
  or training data anywhere in this round's files).
- Limitation: the cross-artifact sync task itself (reading
  space-4 and returning through saveReadinessTip) cannot be
  exercised end-to-end from the sandbox action channel — spawned
  tasks run outside it; the save / refresh / read wiring is
  covered by validate-readiness-tip's wiring checks, the pure
  arbitration suite, and the typechecked build, and the start
  page renders the honest 数据不足 tip until a first sync lands.

## Plan template versioning (W4.1, added 2026-11-02)

Owner-editable plan, versioned templates, snapshot-bound history.
Additive migration 0012 only — no destructive schema change, no
existing column or table altered in meaning.

- Editable surface (owner-only, same gate as the pre-W4.1
  `updatePlan`): the weekly schedule (`plan_schedule`: weekday →
  routine code, including the `swim` / `rest` codes), each
  routine's exercise list (add / delete / reorder), sets,
  target-rep range (`target_reps`), each exercise's weight unit
  (`unit`, the lb/kg enum shared with `workouts.unit`), and each
  exercise's default rest in seconds (`rest_seconds`, integer
  15–600 or NULL; NULL = no per-exercise default). A payload that
  omits `unit` / `rest_seconds` for an exercise keeps its stored
  value; a brand-new exercise defaults to lb / NULL.
- Versioning: `plan_exercises` / `plan_schedule` hold ONLY the
  current version's rows, each stamped with the version that wrote
  it (`plan_version`). Every successful `updatePlan` is ONE
  `planVersionTransition` (pure module
  `server/src/plan-versioning.ts`, no imports, all exports
  validated) inside the existing single atomic batch: the pre-edit
  live rows are cloned verbatim into `plan_exercise_history` /
  `plan_schedule_history` (with their live row id as `source_id`
  and the archival instant), the submitted rows land stamped with
  the new version, and a `plan_versions` registry row records the
  version number + edit time. History rows are append-only: no code
  path updates or deletes them, and a failed save archives nothing
  and creates no version. The seed template is version 1 (its
  registry row lands inside the seed batch under the same
  execution-time guard, before the seeded marker); migration 0012
  backfills a pre-versioning database's current template as
  version 1 the same way.
- `getPlan` additionally returns `template_version` (the current
  template version — a different counter from the internal
  plan_meta consistency token, which stays unexposed as before)
  and `versions` (every version's number, edit time, exercise /
  schedule row counts, and current flag), read inside the same
  version bracket as the plan body. Per the additive-field
  convention, an exercise's `unit` / `rest_seconds` appear in the
  response ONLY when they differ from the defaults (lb / NULL), so
  an untouched plan's response is byte-identical to the pre-W4.1
  shape. The plan editor shows the version list （版本号 + 编辑时间
  + 当前/只读标记） under the save button.
- History cannot be rewritten: `startWorkout` binds each set at
  build time via `bindSetSnapshot` — the set row itself stores the
  exercise name, target range AND default rest of the template
  version in effect (`workout_sets.rest_seconds`, migration 0012),
  and the workout row records that version (`workouts.plan_version`,
  NULL only for pre-versioning sessions). `addSet` copies the
  snapshot (rest included) from the session's own previous set.
  History pages, the completion receipt and the mini-receipt render
  from those stored snapshots only (`historySetDisplay` takes no
  template input — there is no code path by which a newer template
  can render for an older session); history and receipt headers
  label the session with its template version when one is recorded.
- Rest timer: when a set is completed (list flow or guided flow),
  the countdown adopts the completed exercise's snapshot
  `rest_seconds` when one was set, falling back to the timer's
  existing duration behaviour otherwise; the rest card names a
  non-preset duration as the exercise's plan default.
- Start page: the lb/kg switch initialises from today's routine's
  template unit until the user picks a unit manually.
- Gates unchanged: `getPlan` / `updatePlan` stay strictly
  owner-only (the L0.1 sync-channel exception still covers only
  `getDashboard`'s read; nothing here widens it). The W3.2
  progression engine and W3.1–W5.3 exports/signatures are
  untouched; `resolvePlanConflict`'s restore now stamps the
  restored row with the current template version and a
  same-routine sibling's unit (its archive format predates
  unit/rest, so a restored exercise carries no stored rest).
- Verification: `validate-plan-versioning.mjs` (new, bun; 34
  checks) — pure-function assertions on the real
  plan-versioning module, two really-executed source mutations
  that must flip their assertions to FAIL (M1 deletes the version
  clone's re-stamp; M2 makes the transition archive the NEXT rows
  as history, i.e. a history rewrite), migration-0012 backfill
  checks over a populated pre-0012 database, and a real-handler
  end-to-end run (seed v1 → session binds v1 → edit to v2 archives
  v1 verbatim → the completed v1 session still renders its v1
  snapshot through getDashboard → new session binds v2 + rest 150
  → third edit leaves every v1 history row byte-intact →
  out-of-range rest refused with no version created → non-owner
  forbidden with zero version/history writes). Existing suites all
  re-run green in this round, including validate-plan-safe at
  226/226 (its migration-sequence check now expects the contiguous
  0001..0012 sequence, per its own stated invariant). Privacy
  scan: validators use synthetic fixtures only — zero hits.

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
   — a structural change; NOT done.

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

- Owner ruling (2026-10-24, W-HOMEB-001 follow-up): the dated Home B
slot swap executes AUTOMATICALLY when its window opens on
2026-11-16 — no second confirmation. If the owner had already
swapped the slot by hand, the round only verifies and changes
nothing. Pre-execution stored read-back (build audit,
2026-11-16): the stored plan still held `bench-step-up` and no
`lateral-lunge` plan entry, so the swap was executed, not merely
verified.
- The swap (one slot only, everything else byte-identical):
`home_snowboard` `bench-step-up`（Bench 登阶， 2 组， 目标 10) →
`lateral-lunge`（侧向弓步， 2 组， 目标 `10 每侧` — equal volume,
per-side noted). The other 7 Home B exercises are untouched;
`wall-sit`（靠墙静蹲， 3 组 45 秒） stays; Home B stays 8 exercises /
20 sets / ~25 minutes; the taper rule （出行周停练） and the ≥48h
separation from leg day are unchanged; no other routine and no
daily micro-routine item changed.
- Stored-plan application: migration
`0013_home_b_lateral_lunge_swap.sql`, following the 0007/0008
precedent of editing the stored tables directly (a seed-constant
edit alone never reaches an already-stored plan, because
`ensurePlanSeeded` only fills empty tables). The exercise UPDATE
is guarded on `routine = 'home_snowboard' AND exercise_key =
'bench-step-up'`, so on a plan the owner already swapped by hand
it matches zero rows and changes nothing; the schedule-note
UPDATE is guarded on the exact post-0008 note text.
- Seed consistency: `DEFAULT_PLAN_TEMPLATES.home_snowboard` now
carries the same `lateral-lunge` row in the same slot position,
and `DEFAULT_PLAN_SCHEDULE` day-2 note matches the migrated
stored note.
- Day-2 (`home_snowboard`) schedule note, before → after:
before: 「在家 B · 单板 25 分钟，与腿日隔 48 小时以上；Bench 登阶换侧向弓步（侧向弓步→脉冲弓步渐进，等量
2 组），出行周停练」 — after: 「在家 B · 单板 25 分钟，与腿日隔
48 小时以上；侧向弓步已替换 Bench 登阶（2026-11-16 起生效，
侧向弓步→脉冲弓步渐进，等量 2 组），出行周停练」 (now states the
swap as in effect; the 48-hour and taper clauses are preserved
verbatim).
- Version recording: the swap is a dated content migration of the
live plan rows, NOT a plan-template version event — no
`plan_versions` row is created, no history rows are written, and
the rows keep their current `plan_version` stamp, exactly as the
0007/0008 note annotations did. Template versioning continues to
track owner edits made through `updatePlan` only.
- Progression (unchanged, per the existing text-only `lateral-lunge`
guide in `client/src/App.tsx`): three weeks — week 1 bodyweight
lateral lunge, week 2 add 1–2 small pulses at the bottom, week 3
pulse lunge as the main form; no jumping variant. The guide stays
text-only: no demo image, no video (W-HOMEB-001 accuracy rule).
`bench-step-up` keeps its guide, demo pair and muscle-map entry —
historical sessions still reference it; only the plan slot moved.

## Home B retirement (W-HOMEB-RETIRE-001, 2026-12-07, owner ruling)

The owner ruled that snowboard off-snow training is canonical in
the ski-training app (hua-xue-xun-lian) and approved taking Home B
offline here (audit question 2, answered 「2，好的」). Grounds,
verified against the live data before the change: Home B
(`home_snowboard`) had ZERO recorded workouts in its entire
history — the only `home_snowboard` entries anywhere in
`getDashboard` were the 8 plan-derived week-frequency rows. It was
retired, not converted to a generic routine: the owner specified
no replacement content, and inventing one would fabricate a
program.

- Code (`server/src/actions.ts`): `PLAN_TEMPLATE_KEYS` =
  push / pull / legs / home_posture is now the set the plan seed,
  `planTemplatesFromRows`, `validatePlanInput`, `getPlan`
  (routines + plan coverage), and the per-routine dashboard loaders
  (comparable history, progression advice, deload advisory,
  action trends, week frequency) iterate. `DEFAULT_PLAN_TEMPLATES`
  carries no snowboard template; `DEFAULT_PLAN_SCHEDULE` day 2 is
  `rest` with the note 「休息（在家 B · 单板已下线，雪下训练以滑雪
  app 为准）」. `startWorkout` refuses the retired key with a
  readable error; `validatePlanInput` rejects a payload carrying
  the retired template or scheduling it, with its own message.
  The routine key deliberately STAYS in `routineSchema`,
  `ROUTINE_KEYS`, `SCHEDULE_CODES` and the DB enums (schema.ts
  untouched): stored rows, plan history and the workouts CHECK
  keep decoding, and no table rebuild was needed.
- Stored plan (migration 0014, the established direct-edit
  precedent of 0007/0008/0013): the live `home_snowboard` template
  rows are cloned verbatim into `plan_exercise_history` (same
  archive `updatePlan` uses) before deletion; the Wednesday
  schedule row is cloned into `plan_schedule_history` and switched
  to `rest` with the retirement note; any still-unconfirmed
  conflict rows for the routine are closed as
  `resolution = 'retired'`. Nothing else is touched — no workout
  row, no other routine's plan rows, no version-registry change
  (a dated content migration, like 0013, not an `updatePlan`
  version event). Rollback = restore the archived rows from the
  history tables and revert the source changes.
- Client (`client/src/App.tsx`): `ALL_ROUTINES` and
  `SCHEDULE_CODE_LABELS` no longer contain `home_snowboard`, so
  the routine picker, the today card and the plan editor's
  schedule dropdown cannot offer it; the weekly block's taper note
  no longer mentions it. `ROUTINE_META` keeps its `home_snowboard`
  entry solely so a stored workout of that routine would still
  render its label in history (none exists). Exercise guides,
  demo pairs and muscle-map entries for the Home B movements are
  unchanged — they are per-exercise data, shared in part with the
  gym routines (e.g. `tibialis-raise`), and stay available to any
  routine that uses those keys.
- Verification: build/typecheck green; on the sandbox copy of the
  data, `getDashboard` after the change contains ZERO
  `home_snowboard` mentions (was 8, all week-frequency) with every
  other routine's counts byte-identical (push 34, pull 30, legs
  32, home_posture 21; recent workouts 20, action trends 25,
  comparable history 12). `validate-plan-safe.mjs` 226/226 after
  its migration-sequence assertion was extended to 0014, and
  `validate-plan-versioning.mjs` 34/34 after its two seed-count
  expectations were updated 31 → 23 (the retired template's 8
  exercises) — both assertion-only stale-expectation fixes, same
  pattern as prior rounds; the rest of the validator suite is
  green unchanged. Plan-safe's pre-existing check that the
  workouts CHECK still accepts `home_snowboard` passes unchanged,
  confirming the compatibility decision above.
- Platform upgrades v30/v31 (SDK saved-products action): not
  applicable — this artifact has no saved-product lists, no
  `savedProductsAction`, and no `space.json` savedProductLists.
  v32 (widget kit): not applicable — `space.json` has no widget
  target and the artifact ships no Widget.tsx.

## Muscle map v2 + start-screen tabs (2026-12-07, owner: 「一起修完」)

Two fixes from the owner's joint audit of this app and the ski app,
shipped together; no stored data changed (no migration):

- **Map v2 — the 11 plan-v2 keys are mapped.** Plan v2 (template
  version 8, applied 2026-12-07) introduced 11 exercise keys that
  MUSCLE-MAP v1 did not contain, so the W5.1 heatmap and the W6.1
  plan coverage silently undercounted: 计划覆盖 showed 胸 8 planned
  primary sets (actual 19) and 肩中束 0 (actual 4). Both verbatim
  copies of the map (client `MUSCLE_MAP` in `client/src/App.tsx`,
  server copy in `server/src/muscle-heatmap.ts`) gained the same 11
  entries and `MUSCLE_MAP_VERSION` went 1 → 2 in both:
  `seated-chest-fly` 胸 / 肩前束； `machine-chest-press` 胸 /
  肱三头肌·肩前束； `cable-fly-low` 胸 / 肩前束；
  `dumbbell-lateral-raise` 肩中束 / 斜方肌； `seated-cable-curl`
  肱二头肌 / —; `shoulder-flexed-curl` 肱二头肌 / —;
  `neutral-lat-pulldown` 背阔肌 / 肱二头肌； `wide-elbow-row`
  菱形肌·肩后束 / 背阔肌·斜方肌； `straight-arm-pulldown` 背阔肌 /
  肱三头肌； `rhino-squat` 股四头肌·臀大肌 / 核心·腘绳肌；
  `seated-leg-extension` 股四头肌 / —. No new muscle-group names:
  `MUSCLE_GROUPS` (19) is unchanged. Verified against the live
  plan (template v8 rows × the stored schedule: push/pull/legs
  1×/week, home_posture 2×/week) by running the production
  `buildPlanCoverage` over the real rows: 胸 主要 19 组、肩中束
  主要 4 组、`unmappedExercises` empty; the only uncovered groups
  are 前锯肌 / 腹斜肌， which the current templates genuinely do
  not program (their exercises are not in plan v2) — a fact, not a
  mapping gap.
- **防漏校验 (anti-omission guard).** `validate-muscle-heatmap.mjs`
  now pins all 42 mapped keys (the 23 current plan-template keys —
  push 8 + pull 5 + legs 6 + home_posture 4 — plus the 19
  historical keys whose completed sets still feed the heatmap) and
  fails if any is missing from either copy of the map; the pinned
  list itself is asserted to equal the map's key set, so adding a
  plan exercise without mapping it (or mapping without pinning)
  breaks validation loudly instead of undercounting silently.
  `validate-muscle-receipt.mjs`'s expected-map table gained the
  same 11 entries (count 31 → 42, version 1 → 2).
- **Start screen → four tabs.** The start page was one long scroll
  of collapsed `<details>` sections; it is now a sticky pill tab
  bar （今日 / 训练 / 历史 / 计划， `role=tablist/tab/tabpanel`,
  selected state = aria-selected + filled pill + heavier type,
  never colour alone) with only the active tab's panel mounted:
  今日 = hero + readiness tip + today's plan card + daily
  checklist + plan conflicts (the completion receipt still renders
  above the tab bar); 训练 = 换个训练 routine picker + 本周
  (schedule + this week's sessions); 历史 = 上周复盘 + 最近训练 +
  动作趋势 + 近 4 周频率 + 围度与体重 + 肌群恢复热力图； 计划 =
  计划肌群覆盖 + the plan editor. Every section, datum and action
  is the same component as before — presentation only. The
  receipt's 查看本次记录 now switches to the tab holding the
  record （训练 for this week's, 历史 for earlier) before the
  shared focus scroll runs. Each tab keeps its own scroll position
  (`startTabViewKey(tab)` = `start-<tab>`); finishing or
  discarding a workout clears all four tab positions plus the
  legacy `start` key, so the return still starts at the top of
  今日. Cross-reference copy updated to name tabs instead of
  上方/下方 (ThisWeekSection / History boundary lines, the
  coverage 口径's heatmap pointer, the today card's fallbacks).
  Validators updated for the new wiring: validate-guided-flow A6,
  validate-plan-coverage's mount check, validate-scroll-restore's
  StartScreen + finish/discard clear checks. The obsolete
  `.home-details` CSS was replaced by `.start-tabs` styles.

## Flexibility warmups in push/pull/legs (2026-12-07, owner-approved)

The owner approved three flexibility/mobility warmup sets in
conversation (shown in full, then 「把这三套热身加进健身 app 的
推/拉/腿里」) and they are now part of the guided flow's preparation
steps. Presentation/data change only: the steps live in the client
`ROUTINE_META` warmup text (`client/src/App.tsx`), are split by the
existing `warmupStepsFor`, and remain session-local prep — never
workout sets, never in formal set counts, no schema change, no
migration, no stored data touched.

Placement: each set is inserted after the general warm-up
(bike / rower) and before the routine's specific ramp-up (band work,
空杆 / 轻重量), so the barbell/light-weight ramp-up stays last:

- Push (4 → 7 steps): 开书式胸椎旋转每侧 6 次 · 墙面滑墙 10 次 ·
  门框胸小肌动态拉伸每侧 20 秒×2, between 单车 5 分钟 and
  弹力带绕肩.
- Pull (4 → 8 steps): 泡沫轴胸椎伸展 8 次 · 弹力带肩外旋 12 次 ·
  过头上举 8 次 · 半跪髋屈肌拉伸每侧 30 秒×2, between 划船机
  5 分钟 and 死悬垂.
- Legs (5 → 8 steps): 靠墙膝触墙踝泵每侧 10 次（脚跟不离地） ·
  90/90 髋旋转 8 次 · 半跪髋屈肌拉伸每侧 30 秒×2, between 单车
  5 分钟 and 自重深蹲.

Home routines (home_posture / home_snowboard) are unchanged.
Wording, reps and durations are the owner's approved text verbatim.
The 今日 tab's 「先做 N 项准备热身」 count derives from
`warmupStepsFor(...).length`, so it updates automatically (7 / 8 /
8). Verified by `validate-guided-flow.mjs` (37/37, B1–B1d pin the
new steps verbatim, their position, and the new counts; B3 still
asserts steps re-join to the stored warmup text) and
`validate-warmup-kind.mjs` (23/23, unchanged — warmup identity stays
non-persistent).

## Rotation scheduling + shoulder template (ROTATION-001, 2026-12-07)

Owner-approved borrowing #1 from the GitHub borrowing plan
(`workspace/proactivity/github-borrowing-20261207/borrowing-plan.md`
§1): openGym's `rotation.js` + `queue.js` queue model, adapted.

- Modes: `scheduleMode` is `week` (固定周, the pre-existing weekly
  schedule) or `rotation` (轮转). Both definitions coexist at all
  times; switching never deletes the other mode's data. The mode,
  the rotation sequence and the queue state are stored as
  `plan_meta` rows (`schedule_mode` / `rotation_sequence` /
  `rotation_state`) — deliberately outside the versioned plan
  tables, so `updatePlan`'s template transition never touches
  them and editing the plan preserves queue progress exactly.
- Queue model (pure module `server/src/rotation.ts`): the sequence
  is 推 → 拉 → 腿 → rest → 游+肩, stored as
  `["push","pull","legs","rest","shoulder"]` (the shoulder step is
  the swim+shoulder day; it completes via a shoulder workout). The
  next session is the first uncompleted step of the current cycle
  — never bound to a weekday. A missed day changes nothing (no
  expiry, skip or penalty). `completeWorkout` records the first
  uncompleted step with the workout's routine; the rest step is
  recorded only at the queue head via the owner's explicit
  `completeRotationStep` tap. Closing a cycle starts the next
  cycle on the LA calendar day AFTER the closing completion
  (`startsOn` = closing date + 1); work dated before a cycle's
  `startsOn` never counts in it. A sequence edit keeps the cycle,
  `startsOn`, and every completed step whose index + code still
  match.
- Today page: in rotation mode it reads the queue (next step,
  cycle number, per-step ✓/▶/○ + text + completion dates); in week
  mode it is unchanged (weekday schedule). The plan tab carries
  the 固定周 ⇄ 轮转 switch (`updateScheduleMode`).
- Shoulder day as a formal template: `shoulder` joined
  `PLAN_TEMPLATE_KEYS`, the `workouts.routine` enum (schema +
  migration 0015, which rebuilds the workouts CHECK constraint and
  seeds the template rows under the current plan version when the
  plan is already seeded). Content is the 《训练计划 v2》 PDF
  (2026-12, `goals/fit/files/chest-and-ski-training-plans/`)
  shoulder day, first-cycle dosing (4 sets each, per the PDF's
  量力提醒 adaptation of the original ~6 sets to failure):
  肩胛上顶 · Push-up Plus 4×12 (the PDF's 练前 肩胛上顶, carried
  as a template exercise per the owner's brief), 坐姿史密斯推肩
  4×力竭, 哑铃侧平举（正式版） 4×力竭, 绳索面拉 4×力竭, 前平举
  4×力竭. The PDF's other 练前 items （颈伸肌撑起 / 外旋推举 /
  侧平举双旋转位激活） live in the shoulder warmup text, not the
  template. New exercise keys `smith-shoulder-press` /
  `front-raise` were added to MUSCLE_MAP (both copies, version
  2 → 3) in the same change, so plan coverage / heatmap never
  undercount them.
- Untouched by design: all stored workouts/sets history, the v8
  (template version 8) push/pull/legs contents, and the three
  flexibility warmup sets in push/pull/legs.
- Evidence: `validate-rotation.mjs` (40 checks: real rotation
  module over synthetic data — queue advance, missed-day no-op,
  out-of-order counting, rest head rule, cycle rollover to the
  next day, startsOn gating, sequence-edit preservation, corrupt
  state fallback, 2 mutation checks, wiring) plus the full
  regression suite re-run green (plan-safe 226, plan-versioning
  34, muscle-heatmap 25, muscle-receipt 30 with their pinned map /
  migration / seed expectations updated to the v3 map, 44 keys,
  migration 0015 and the 28-exercise seed).

## Muscle map v4 — leg-press (2026-12-08, owner: 「改成这个吧，没深蹲架了」)

- The owner photographed the gym's Life Fitness Linear Leg Press
  and had the legs-day main lift swapped (via `updatePlan`) to the
  new key `leg-press`（倒蹬 · 腿举， 4×10–12) — no squat rack at
  that gym. The plan swap itself was a data change, not code.
- Map v4 adds exactly one entry to both verbatim copies of
  `MUSCLE_MAP` (client `client/src/App.tsx`, server
  `server/src/muscle-heatmap.ts`), `MUSCLE_MAP_VERSION` 3 → 4 in
  both: `leg-press` — primary 股四头肌 / 臀大肌， secondary
  腘绳肌 / 小腿， matching the highlighted muscles on the
  machine's placard in the owner's photo. No new muscle-group
  names: `MUSCLE_GROUPS` (19) is unchanged. Before this, the W6.1
  plan coverage listed 倒蹬 · 腿举 under `unmappedExercises` and
  undercounted 股四头肌 / 臀大肌 planned primary sets.
- Validators updated in the same change:
  `validate-muscle-heatmap.mjs` (45 keys, version 4, `leg-press`
  added to the pinned anti-omission list) and
  `validate-muscle-receipt.mjs` (expected map + `leg-press`
  entry, 45 keys, version 4). Nothing else changed: no template,
  plan, schedule, or history data touched by this edit.

## Shoulder merged into the three-way split (W-SHOULDER-MERGE-001, 2026-12-09)

Owner ruling: 「我们还是把肩融进已有的吧，只做三分化训练」 — the
standalone shoulder day (added 2026-12-07 as ROTATION-001) is
retired; shoulder work is distributed into the existing push/pull
days. Only push/pull/legs remain as gym templates (plus Home A).

- **Where each shoulder exercise went** (migration 0016, applied
  to the live plan rows verbatim — name / sets / target / unit /
  rest / plan_version all carried from the shoulder rows):
  坐姿史密斯推肩 `smith-shoulder-press` 4×力竭 → push, right after
  双杠臂屈伸 (the day's shoulder press slot); 前平举 `front-raise`
  4×力竭 → push, right after 哑铃侧平举； 肩胛上顶 · Push-up Plus
  `push-up-plus` 4×12 → push, last (finisher); 绳索面拉 `face-pull`
  4×力竭 → pull, last （后束 finisher, back to the pull day it left
  in plan v2). The shoulder day's fifth exercise, 哑铃侧平举
  （正式版） `lateral-raise` 4×力竭， is NOT duplicated: push day
  already trains the same movement as 哑铃侧平举
  `dumbbell-lateral-raise` 4 组， so the shoulder copy is absorbed
  by it. Result on the live plan: push 8 → 11 个动作 / 31 → 43 组，
  pull 5 → 6 个动作 / 21 → 25 组； legs and home_posture untouched.
  The retired shoulder rows are archived verbatim into
  `plan_exercise_history` (0014 pattern) before deletion; any
  unresolved shoulder plan conflicts are closed as 'retired'; a
  stored schedule row naming shoulder (none existed) would become
  a swim row. Push/pull `sort_order`s are re-stamped by exercise
  key (unknown extra keys keep their relative order after the
  known ones). All stored workouts/sets history is untouched —
  no shoulder workout was ever recorded.
- **Code**: `shoulder` leaves `PLAN_TEMPLATE_KEYS` and joins
  `RETIRED_ROUTINE_KEYS` (the key stays in `routineSchema` /
  `ROUTINE_KEYS` / the workouts enum for stored-row decoding,
  exactly like `home_snowboard`); `validatePlanInput` rejects a
  shoulder template or schedule row with its own message;
  `startWorkout` refuses it via the template-key check. The seed
  defaults lose the shoulder template (fresh-seed count 28 → 23);
  the old pre-v2 defaults already distributed shoulder work
  （推： 站姿推举 / 侧平举 / Push-up Plus; 拉： 面拉）, so no default
  content changed beyond the removal.
- **Rotation**: `shoulder` is no longer a step code;
  `DEFAULT_ROTATION_SEQUENCE` is now ["push","pull","legs",
  "rest","swim"] — the old 游+肩 step becomes a standalone swim
  step, completed by the owner's tap at the queue head like rest
  (swimming itself is unchanged: it was never a strength day).
  Migration 0016 rewrites a stored sequence naming shoulder to
  the new default; any other stored sequence naming shoulder
  fails validation and falls back to the default, and
  `parseRotationState` drops the stale shoulder completion entry
  (its index now names swim). Queue progress for push/pull/legs/
  rest is preserved.
- **Client**: picker (`ALL_ROUTINES`), schedule labels and
  rotation step labels lose shoulder; `ROUTINE_META` keeps its
  shoulder entry only so a stored shoulder workout would still
  render in history. The rotation today card's 游+肩 note is
  replaced by merge notes on the push card （史密斯推肩 / 前平举 /
  肩胛上顶都在这一节） and the pull card （面拉在最后）. The
  shoulder day's activation warmup items that are not already in
  push's warmup — 外旋推举 2 组 · 侧平举双旋转位激活各 2 组轻重量 —
  move into the push warmup (7 → 9 steps, before 空杆卧推）;
  颈伸肌撑起 / 肩胛上顶 warmup items do not move （颈部由每日微练
  与在家 A 覆盖， 肩胛上顶 is now a push template exercise).
  `ROUTINE_META` counts for push/pull updated to the merged live
  plan (11 个动作 · 43 组 / 6 个动作 · 25 组）.
- **Evidence**: migration verified on the sandbox copy of the
  real database via `getDashboard` week-frequency (plan-derived):
  push lists the 11 exercises in the intended order with the
  moved rows at their shoulder-day doses, pull lists 6 with
  绳索面拉 last, no shoulder entries remain, legs/home unchanged.
  Full validator suite green after expectation updates:
  validate-rotation 44 (new default sequence + retired-code
  rejection + 0016 wiring), validate-plan-versioning 34 (seed
  count 23, 0016 archiving in the all-migrations path),
  validate-plan-safe 226 (migration count 16), validate-guided-
  flow 38 (push warmup 9 steps, B1b2 pins the merged activation
  steps), validate-muscle-heatmap 25 (smith/front-raise re-pinned
  as current push keys; map itself unchanged, still 45 keys /
  version 4), plus all other suites unchanged and passing.

## L0.3 / L0.5 privacy boundary (2026-12-10)

- **Exact online action surface (15):** `getDashboard`,
  `saveReadinessTip`, `refreshReadinessTip`, `startWorkout`,
  `updateSet`, `addSet`, `completeWorkout`, `discardWorkout`,
  `getPlan`, `updatePlan`, `updateScheduleMode`,
  `completeRotationStep`, `resolvePlanConflict`,
  `saveBodyMeasurement`, `toggleDailyItem`.
- **L0.3 audit result:** every handler already had its owner/sync
  gate before private DB access, spawn, fetch, or invalidation, so
  no gate or response contract was changed. The approved/existing
  no-viewer sync semantics remain only on `getDashboard`,
  `saveReadinessTip`, and `refreshReadinessTip`; a present
  non-owner is refused on all 15, and no/null viewer is refused on
  the other 12. Existing typed `forbidden: true` empty shapes are
  preserved and echo no caller field.
- **L0.5 changes:** a local action boundary preserves deliberate
  fixed `SafeActionError` categories (with no stack) and replaces
  every other handler exception with `操作失败，请稍后再试`;
  plan/session validation and the client plan editor no longer
  echo caller routine/key/name/flag values; pure trend invariant
  errors no longer include an exercise key or date; the SDK's
  automatic client failure notice maps only stable categories to
  fixed Chinese copy. Normal owner training/health display, plan
  content, formulas, schema, migrations, and UI structure are
  unchanged.
- **Evidence:** `validate-l0-privacy.mjs` executes the real
  handlers with synthetic effect counters and a fresh in-memory
  migrated database: 112 passed, 0 failed (39 unauthorized
  handler cases, authorized states for all 15 actions, upstream
  sentinel failures for all 15, source scans, and 4 mutation
  flips). Typecheck passed. All 25 pre-existing validation scripts
  also passed (1,204 checks total).
- **Limitations:** SDK request-schema validation runs before a
  handler, so the typed-forbidden matrix covers schema-valid direct
  calls; malformed sentinel requests were separately shown to
  produce sentinel-free schema issues and cannot run handler/DB
  code. No real sync, real identity session, or real training data
  was used in this validation. The repository copy was not supplied
  for comparison; by online chronology, the newer actions most
  likely absent from an older copy are `saveBodyMeasurement`
  (2026-11-01), `saveReadinessTip` / `refreshReadinessTip`
  (2026-11-02), and `updateScheduleMode` /
  `completeRotationStep` (2026-12-07). The global error boundary
  and new validator cover them; no handler-specific gate code was
  changed.

## L1.1–L1.5 readiness sync state (2026-12-10, implementer delivery)

- **Source:** unchanged — the one external source is 健康看板
  (space-4) `getDashboard.readinessAdvice`, via the spawned sync
  task and `saveReadinessTip`. No new external source, no real sync
  run for this slice.
- **State:** additive migration 0017 `readiness_tip_sync_state`
  (one row per source: status idle/running/success/error, task id,
  attempt id, last attempt/success instants, fixed concise
  result/error). Starts empty; a pre-0017 cache keeps null
  attempt/success (unknown, never derived). Refresh claims an
  attempt atomically (repeat clicks reuse the running task), the
  task must return the attempt id verbatim (missing/old ids write
  nothing), 10 minutes without callback settles a retryable
  timeout, only an applied or same-version-duplicate callback
  moves last success, and every failure preserves the last advice
  and success instant. Cache writes re-check the source-version
  guard inside the atomic batch. `task_id` is owner-only; the
  viewer-less exception is not widened.
- **Single-source partial success:** advice failure leaves the
  local training body wholly working and untouched; the advice
  section keeps the last success under a failed-attempt label.
- **UI:** symbol+text status, 数据日期 / 最后成功同步 / 本次·上次尝试
  shown apart, stale line by DATA date (America/Los_Angeles daily cycle); polling only while the stored
  state is running (no fixed-duration completion guess).
- **Evidence:** `validate-readiness-sync-state.mjs` 42/42 (real
  handlers, in-memory migrated SQLite, faked spawn/viewer/clock,
  3 mutation flips); all 27 validators 1,358 checks; typecheck.
- **Rollback:** revert the source files; migration 0017's table is
  additive and inert if left in place (no training/plan/advice row
  was changed by it).

## Rotation progress repositioned by code (2026-12-10, owner-approved)

- **Cause**: migration 0016 rewrote the stored rotation sequence
  to ["push","pull","legs","rest","swim"] but did not reposition
  the queue's completed entries. Legs, rest and pull were left at
  indexes 0/1/4, and `parseRotationState` drops any entry whose
  index no longer names its code — so the three completions read
  as no progress at all, and completing push would have restarted
  the cycle at pull instead of reaching swim.
- **Repair**: migration 0018 is a one-off, progress-only fix. It
  updates only the `plan_meta` `rotation_state` row, only while
  the stored sequence is the three-way default and a pull/legs/
  rest entry is actually misplaced, repositioning completed
  entries by code (pull→1, legs→2, rest→3) and preserving every
  dateKey, workoutId, the cycle, `startsOn` and
  `lastCycleCompletedOn`. Workout records, sets, templates, the
  schedule and the sequence itself are untouched; no code or
  parser rule changed (the index+code preservation rule for
  sequence edits stands). A fresh database, correct progress, or
  a different stored sequence is a no-op.
- **Evidence**: `validate-rotation.mjs` 54/54 — the real 0018 SQL
  executed on an in-memory database seeded with the diagnosed
  misplaced shape (synthetic ids/dates): entries land at 1/2/3
  with all other fields preserved, the real parser then keeps all
  three, next stays push, completing push goes straight to swim,
  and workout/template/sequence rows are unchanged; plus
  correct-progress, different-sequence and fresh-database no-ops.
  `validate-plan-safe.mjs` 226, `validate-readiness-sync-state.mjs`
  42 and `validate-plan-versioning.mjs` 34 re-run green with their
  migration-count expectations updated to 0018.

## L2.1 provenance beside conclusions (2026-12-10, space-6 slice)

- **Audit:** every user-visible conclusion / derived value in the
  live code was inventoried: current-week and this-week counts,
  schedule/today, weekly review statistics + progression advice,
  deload cards, readiness tip + sync times, completion receipt
  (counts, previous, advice, muscle facts), exercise muscles,
  plate/warmup, exercise-block previous mark, rest timer, active
  progress/save aggregate, guided prefill + plate line, pain
  reminder, history duration/volume, action trends (completion,
  volume, best set, Epley 1RM), week-frequency states/baselines/
  tonnage, muscle heatmap, plan coverage, body trends, daily
  checklist, plan conflicts, plan-editor versions, rotation next
  step (today card + schedule mode), fixed today schedule and the
  routine selector. Already-compliant copy (section 口径 lines,
  advice 依据, missing-signal lists, symbol+text states) was kept
  verbatim; only the gaps were filled.
- **Change (presentation only):** one collapsed
  「来源、公式与缺失项 · 【kind】」 details per surface (25 specs,
  27 notes in `client/src/App.tsx`, minimal CSS in `theme.css`).
  Each states value classes with distinct text labels
  (【原始记录】/【派生值】/【推断值】/【计划值】/【静态假设】/
  【外部派生值】), the real source window, the formula/assumptions
  the code actually uses, missing-data handling, and — where the
  data knows it — the dynamic 当前缺失 (e.g. deload empty metrics,
  readiness missing fields, receipt exercises without a comparable
  record). Honest unknowns are stated, not filled: the readiness
  score formula is not held in this app; the client passes no
  readiness_score so that deload signal cannot fire here; weekly
  review statistics read the recent-20 sample; prefill carries no
  marker; plan coverage uses weekly schedule rows even in rotation
  mode; selector fallback copy is unlabelled. No formula, plan,
  rotation, data口径, data, schema, permission or sync state
  machine changed; no sync or mutation was triggered.
- **Evidence:** `validate-provenance.mjs` 20/20 (real specs/builders
  extracted verbatim, wiring table, copy-vs-production-formula
  cross-checks, 6 mutation flips: label/来源/缺失项/formula/wiring
  x2); all 29 validators 1,457 checks green (the four handler
  validators under bun, as their headers specify); typecheck.
- **Rollback:** revert `client/src/App.tsx`, `client/src/theme.css`
  and drop the validator; nothing stored was touched.

## L2.3 — mutation saving / saved / error (2026-12-10)

- **Audit (12 client mutations):** refreshReadinessTip (L1 persistent
  ⟳/✓/✕ + retry verified, not rebuilt; start-failure note gained ✕ +
  retry wording), updateSet (row + guided already three-state with
  draft-preserving failure; gained symbols, named error, explicit
  retry labels), completeWorkout (already pending/error/receipt;
  gained ⟳/✓/✕ + retry button), saveBodyMeasurement and updatePlan
  (three-state text existed but the ✓ note could vanish on the
  success refetch — same-date refetch no longer clears it, and the
  plan note is owned above the plan-keyed editor), and the gaps:
  addSet, discardWorkout, toggleDailyItem, resolvePlanConflict,
  completeRotationStep, updateScheduleMode, startWorkout had missing
  saved and/or error text, and addSet/discard/toggle/start treated a
  business refusal as success.
- **Change (client only):** every mutation now shows Chinese
  symbol+text ⟳ saving / ✓ saved / ✕ error naming what failed;
  refusals take the error path; failure keeps the user's input
  (drafts, form, plan draft, unflipped checklist state, unmoved
  queue/mode, chosen routine+unit) with a clickable retry (dedicated
  button keeping the failed args, or the same control named in the
  text). Screen-swapping successes (start/discard) keep their ✓ in an
  App-level notice; conflict/rotation ✓ survives the panel/branch
  change. Error copy is fixed Chinese or the server's sanitized
  message — no raw JSON, paths or training detail. No formula, plan
  content, rotation logic, data, schema, permission gate or sync
  state machine changed; no sync or real mutation was triggered.
- **Evidence:** `validate-l2-mutation-states.mjs` 29/29 (inventory of
  exactly 12 mutations, three-state/retry/preservation wiring, 12
  mutation flips); typecheck; existing relevant validators green
  (autosave 69, finish 98, guided 38, start 66, rotation 54,
  plan-safe 226, body 26, receipt 37, readiness-sync 42,
  readiness-tip 34, dialog-focus 69, provenance 20, l0-privacy 112,
  plan-versioning 34, rir-rpe 103, scroll 28). One guided-flow slice
  marker updated for the moved start-error banner.
- **Rollback:** revert `client/src/App.tsx`, `client/src/theme.css`,
  `validate-guided-flow.mjs` marker and drop the new validator;
  nothing stored was touched.

## L2.4 — six distinct data states (2026-12-10)

- **Audit (code-actual surfaces):** read paths getDashboard (App),
  getPlan (StartScreen), receipt read-back; today = readiness tip +
  sync, rotation next step / week schedule, daily checklist, plan
  conflicts (absent by design when none); train = routine selector,
  this-week progress/schedule/detail; active workout = guided
  warmup/sets, exercise blocks (previous mark/prefill), compact
  current week, rest timer, finish gate; history = weekly review +
  deload cards (only when suggested), recent history, action
  trends, 4-week frequency, body trends + form, muscle heatmap +
  map; plan = schedule mode, coverage, editor + template versions.
- **Taxonomy (client only):** one symbol + Chinese label per state —
  ⟳ 加载中 / ○ 暂无记录 / ⊘ 无权限 / ◐ 部分数据 / ✕ 读取失败 /
  ⚠ 已过期 (`dataStateMeta` + `StateNote`; border style/tint only
  support the text). Pure `dashboardReadPhase` / `planReadPhase`
  decide the two read paths so pending never flashes a fake empty,
  forbidden never poses as failure/empty (and suppresses even the
  last good plan), and a failed re-read with data in hand keeps the
  last good data visible under an explicit ✕ banner with a
  read-only retry instead of blanking the app. Receipt read-back
  gained its own forbidden phase.
- **Empty vs partial:** empties state truly-none + next step;
  an undefined payload section (trends/frequency/heatmap/body/
  readiness) is ◐ partial, not empty. Partials keep the existing
  data, name what is missing (week bucket, missing routines/advice,
  no previous set, weight/reps gaps, no best set/1RM, no-record/
  uncertain weeks, unmapped exercises, coverage absent, missing
  circumferences, no version registry, no comparable receipt
  record) and which conclusion is blocked; missing is never 0.
- **Stale:** only the existing L1.5 readiness rule (advice data
  date before LA today); the line now names the data date and last
  successful sync. No other surface has a freshness threshold, so
  none claims one — existing dates stay as they were. Plan-conflict
  `stale` outcome and L2.3 mutation three-states unchanged.
- **No change:** plan/rotation, prefill, progression, autosave/
  finish gate, formulas, permission semantics, schema, data
  sources; no migration, no new payload field (existing payloads
  already distinguish all six), no real mutation probed. Retry
  controls raised to >= 44px.
- **Evidence:** `validate-l2-state-designs.mjs` 26/26 (executed
  taxonomy + phase matrices + stale line, surface inventory, 10
  mutation flips); typecheck; all 30 existing validators green,
  same counts as before the change.
- **Rollback:** revert `client/src/App.tsx`, `client/src/theme.css`
  and drop the new validator + this section; nothing stored was
  touched.
