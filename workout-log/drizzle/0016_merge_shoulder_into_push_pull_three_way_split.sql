INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
SELECT 'push', 100, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version
FROM plan_exercises
WHERE routine = 'shoulder' AND exercise_key = 'smith-shoulder-press'
  AND EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded')
  AND NOT EXISTS (SELECT 1 FROM plan_exercises WHERE routine = 'push' AND exercise_key = 'smith-shoulder-press');
--> statement-breakpoint
INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
SELECT 'push', 101, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version
FROM plan_exercises
WHERE routine = 'shoulder' AND exercise_key = 'front-raise'
  AND EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded')
  AND NOT EXISTS (SELECT 1 FROM plan_exercises WHERE routine = 'push' AND exercise_key = 'front-raise');
--> statement-breakpoint
INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
SELECT 'push', 102, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version
FROM plan_exercises
WHERE routine = 'shoulder' AND exercise_key = 'push-up-plus'
  AND EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded')
  AND NOT EXISTS (SELECT 1 FROM plan_exercises WHERE routine = 'push' AND exercise_key = 'push-up-plus');
--> statement-breakpoint
INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
SELECT 'pull', 100, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version
FROM plan_exercises
WHERE routine = 'shoulder' AND exercise_key = 'face-pull'
  AND EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded')
  AND NOT EXISTS (SELECT 1 FROM plan_exercises WHERE routine = 'pull' AND exercise_key = 'face-pull');
--> statement-breakpoint
INSERT INTO plan_exercise_history (source_id, routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version, archived_at)
SELECT id, routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM plan_exercises
WHERE routine = 'shoulder';
--> statement-breakpoint
DELETE FROM plan_exercises WHERE routine = 'shoulder';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = sort_order + 100 WHERE routine IN ('push', 'pull');
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 0 WHERE routine = 'push' AND exercise_key = 'seated-chest-fly';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 1 WHERE routine = 'push' AND exercise_key = 'machine-chest-press';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 2 WHERE routine = 'push' AND exercise_key = 'incline-dumbbell-press';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 3 WHERE routine = 'push' AND exercise_key = 'dips';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 4 WHERE routine = 'push' AND exercise_key = 'smith-shoulder-press';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 5 WHERE routine = 'push' AND exercise_key = 'cable-fly-low';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 6 WHERE routine = 'push' AND exercise_key = 'dumbbell-lateral-raise';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 7 WHERE routine = 'push' AND exercise_key = 'front-raise';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 8 WHERE routine = 'push' AND exercise_key = 'seated-cable-curl';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 9 WHERE routine = 'push' AND exercise_key = 'shoulder-flexed-curl';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 10 WHERE routine = 'push' AND exercise_key = 'push-up-plus';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 0 WHERE routine = 'pull' AND exercise_key = 'close-lat-pulldown';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 1 WHERE routine = 'pull' AND exercise_key = 'close-seated-row';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 2 WHERE routine = 'pull' AND exercise_key = 'neutral-lat-pulldown';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 3 WHERE routine = 'pull' AND exercise_key = 'wide-elbow-row';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 4 WHERE routine = 'pull' AND exercise_key = 'straight-arm-pulldown';
--> statement-breakpoint
UPDATE plan_exercises SET sort_order = 5 WHERE routine = 'pull' AND exercise_key = 'face-pull';
--> statement-breakpoint
INSERT INTO plan_schedule_history (source_id, day_index, routine_code, note, plan_version, archived_at)
SELECT id, day_index, routine_code, note, plan_version, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM plan_schedule
WHERE routine_code = 'shoulder';
--> statement-breakpoint
UPDATE plan_schedule
SET routine_code = 'swim',
    note = '游泳 20–30 分钟（原游+肩，肩已并入推/拉日）'
WHERE routine_code = 'shoulder';
--> statement-breakpoint
UPDATE plan_exercise_conflicts
SET resolved_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
    resolution = 'retired'
WHERE routine = 'shoulder'
  AND resolved_at IS NULL;
--> statement-breakpoint
UPDATE plan_meta
SET value = '["push","pull","legs","rest","swim"]'
WHERE key = 'rotation_sequence'
  AND value LIKE '%"shoulder"%';
