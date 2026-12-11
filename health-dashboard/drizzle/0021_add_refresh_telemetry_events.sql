CREATE TABLE `refresh_telemetry_events` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `source` text NOT NULL,
  `attempt_id` text NOT NULL,
  `event` text NOT NULL,
  `outcome` text,
  `occurred_at` integer NOT NULL,
  `source_read_started_at` integer,
  `data_date` text
);
--> statement-breakpoint
CREATE INDEX `refresh_telemetry_source_attempt_idx` ON `refresh_telemetry_events` (`source`, `attempt_id`, `occurred_at`);
