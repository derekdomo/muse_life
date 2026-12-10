INSERT INTO plan_exercise_history (source_id, routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version, archived_at)
SELECT id, routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM plan_exercises
WHERE routine = 'home_snowboard';
--> statement-breakpoint
DELETE FROM plan_exercises WHERE routine = 'home_snowboard';
--> statement-breakpoint
INSERT INTO plan_schedule_history (source_id, day_index, routine_code, note, plan_version, archived_at)
SELECT id, day_index, routine_code, note, plan_version, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM plan_schedule
WHERE routine_code = 'home_snowboard';
--> statement-breakpoint
UPDATE plan_schedule
SET routine_code = 'rest',
    note = '休息（在家 B · 单板已下线，雪下训练以滑雪 app 为准）'
WHERE routine_code = 'home_snowboard';
--> statement-breakpoint
UPDATE plan_exercise_conflicts
SET resolved_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
    resolution = 'retired'
WHERE routine = 'home_snowboard'
  AND resolved_at IS NULL;
