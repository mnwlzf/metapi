ALTER TABLE `accounts` ADD `intelligence_blocked` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `account_tokens` ADD `intelligence_blocked` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `account_tokens` ADD `manual_disabled` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `account_tokens` SET `manual_disabled` = 1 WHERE `enabled` = 0 AND `value_status` = 'ready';
--> statement-breakpoint
CREATE TABLE `intelligence_probe_keys` (
  `id` text PRIMARY KEY NOT NULL,
  `account_id` integer NOT NULL REFERENCES `accounts`(`id`) ON DELETE cascade,
  `token_id` integer REFERENCES `account_tokens`(`id`) ON DELETE cascade,
  `mode` text DEFAULT 'auto' NOT NULL,
  `model` text,
  `last_run_at` text,
  `last_quality` text,
  `last_reason` text,
  `last_model` text,
  `last_run_id` text
);
--> statement-breakpoint
CREATE INDEX `intelligence_probe_keys_account_idx` ON `intelligence_probe_keys` (`account_id`);
--> statement-breakpoint
CREATE TABLE `intelligence_probe_logs` (
  `id` text PRIMARY KEY NOT NULL,
  `run_id` text NOT NULL,
  `key_id` text NOT NULL,
  `site_name` text NOT NULL,
  `key_name` text NOT NULL,
  `site_id` integer REFERENCES `sites`(`id`) ON DELETE set null,
  `account_id` integer REFERENCES `accounts`(`id`) ON DELETE set null,
  `token_id` integer REFERENCES `account_tokens`(`id`) ON DELETE set null,
  `model` text NOT NULL,
  `rate` real,
  `attempt` integer NOT NULL,
  `status` text NOT NULL,
  `reason` text,
  `has_html` integer DEFAULT false NOT NULL,
  `result_json` text,
  `started_at` text NOT NULL,
  `finished_at` text,
  `expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `intelligence_probe_logs_expires_idx` ON `intelligence_probe_logs` (`expires_at`);
--> statement-breakpoint
CREATE INDEX `intelligence_probe_logs_key_started_idx` ON `intelligence_probe_logs` (`key_id`, `started_at`);
--> statement-breakpoint
CREATE INDEX `intelligence_probe_logs_started_idx` ON `intelligence_probe_logs` (`started_at`);
