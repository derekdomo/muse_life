ALTER TABLE refresh_state ADD COLUMN last_attempt_at INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_state ADD COLUMN last_success_at INTEGER;
