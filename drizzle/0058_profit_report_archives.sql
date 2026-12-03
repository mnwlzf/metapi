CREATE TABLE `profit_report_archives` (
	`day` text PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	`time_zone` text NOT NULL,
	`archived_at` text NOT NULL,
	`note` text NOT NULL,
	`revenue` real NOT NULL,
	`upstream` real NOT NULL,
	`profit` real NOT NULL,
	`payload` longtext NOT NULL,
	`digest` text NOT NULL
);
