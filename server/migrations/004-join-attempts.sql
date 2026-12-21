CREATE TABLE `join_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`room_id` text NOT NULL,
	`name` text NOT NULL,
	`report` text NOT NULL,
	`created` integer NOT NULL,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `join_attempts_room_idx` ON `join_attempts` (`room_id`,`created`);
