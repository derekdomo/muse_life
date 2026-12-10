CREATE TABLE workouts_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  routine TEXT NOT NULL CHECK (routine IN ('push', 'pull', 'legs', 'shoulder', 'home_posture', 'home_snowboard')),
  unit TEXT NOT NULL DEFAULT 'lb' CHECK (unit IN ('lb', 'kg')),
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  initializing INTEGER NOT NULL DEFAULT 0,
  session_rpe INTEGER,
  pain_flags TEXT,
  session_notes TEXT,
  plan_version INTEGER
);
--> statement-breakpoint
INSERT INTO workouts_new (id, routine, unit, started_at, completed_at, initializing, session_rpe, pain_flags, session_notes, plan_version)
SELECT id, routine, unit, started_at, completed_at, initializing, session_rpe, pain_flags, session_notes, plan_version FROM workouts;
--> statement-breakpoint
DROP TABLE workouts;
--> statement-breakpoint
ALTER TABLE workouts_new RENAME TO workouts;
--> statement-breakpoint
CREATE INDEX workouts_completed_at_idx ON workouts(completed_at);
--> statement-breakpoint
INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
SELECT 'shoulder', 0, 'push-up-plus', '肩胛上顶 · Push-up Plus', 4, '12', 'lb', NULL, COALESCE((SELECT MAX(plan_version) FROM plan_exercises), 1)
WHERE EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded')
  AND NOT EXISTS (SELECT 1 FROM plan_exercises WHERE routine = 'shoulder');
--> statement-breakpoint
INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
SELECT 'shoulder', 1, 'smith-shoulder-press', '坐姿史密斯推肩', 4, '力竭', 'lb', NULL, COALESCE((SELECT MAX(plan_version) FROM plan_exercises), 1)
WHERE EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded')
  AND NOT EXISTS (SELECT 1 FROM plan_exercises WHERE routine = 'shoulder' AND exercise_key = 'smith-shoulder-press');
--> statement-breakpoint
INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
SELECT 'shoulder', 2, 'lateral-raise', '哑铃侧平举（正式版）', 4, '力竭', 'lb', NULL, COALESCE((SELECT MAX(plan_version) FROM plan_exercises), 1)
WHERE EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded')
  AND NOT EXISTS (SELECT 1 FROM plan_exercises WHERE routine = 'shoulder' AND exercise_key = 'lateral-raise');
--> statement-breakpoint
INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
SELECT 'shoulder', 3, 'face-pull', '绳索面拉', 4, '力竭', 'lb', NULL, COALESCE((SELECT MAX(plan_version) FROM plan_exercises), 1)
WHERE EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded')
  AND NOT EXISTS (SELECT 1 FROM plan_exercises WHERE routine = 'shoulder' AND exercise_key = 'face-pull');
--> statement-breakpoint
INSERT INTO plan_exercises (routine, sort_order, exercise_key, exercise_name, sets, target_reps, unit, rest_seconds, plan_version)
SELECT 'shoulder', 4, 'front-raise', '前平举', 4, '力竭', 'lb', NULL, COALESCE((SELECT MAX(plan_version) FROM plan_exercises), 1)
WHERE EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded')
  AND NOT EXISTS (SELECT 1 FROM plan_exercises WHERE routine = 'shoulder' AND exercise_key = 'front-raise');
