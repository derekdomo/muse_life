CREATE TABLE `refresh_state` (
  `source` text PRIMARY KEY NOT NULL CHECK (`source` IN ('health', 'strength')),
  `status` text NOT NULL CHECK (`status` IN ('idle', 'running', 'success', 'error')),
  `task_id` text,
  `attempt_id` text,
  `last_attempt_at` integer,
  `last_success_at` integer,
  `result` text,
  `error` text,
  `error_code` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
