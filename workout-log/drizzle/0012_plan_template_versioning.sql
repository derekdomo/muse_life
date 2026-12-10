ALTER TABLE plan_exercises ADD COLUMN unit TEXT NOT NULL DEFAULT 'lb';
--> statement-breakpoint
ALTER TABLE plan_exercises ADD COLUMN rest_seconds INTEGER;
--> statement-breakpoint
ALTER TABLE plan_exercises ADD COLUMN plan_version INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE plan_schedule ADD COLUMN plan_version INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE workouts ADD COLUMN plan_version INTEGER;
--> statement-breakpoint
ALTER TABLE workout_sets ADD COLUMN rest_seconds INTEGER;
--> statement-breakpoint
CREATE TABLE plan_versions (
  version INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE plan_exercise_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL,
  routine TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  exercise_key TEXT NOT NULL,
  exercise_name TEXT NOT NULL,
  sets INTEGER NOT NULL,
  target_reps TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'lb',
  rest_seconds INTEGER,
  plan_version INTEGER NOT NULL,
  archived_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE plan_schedule_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL,
  day_index INTEGER NOT NULL,
  routine_code TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  plan_version INTEGER NOT NULL,
  archived_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO plan_versions (version, created_at, note)
SELECT 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000, '版本化起点：迁移时的现行模板'
WHERE EXISTS (SELECT 1 FROM plan_meta WHERE key = 'seeded');
