DROP TABLE `alert_deliveries`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`email` text,
	`phone` text,
	`relation` text NOT NULL,
	`is_primary` integer DEFAULT false NOT NULL,
	`available` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_contacts`("id", "user_id", "name", "email", "phone", "relation", "is_primary", "available", "created_at") SELECT "id", "user_id", "name", NULL, "phone", "relation", "is_primary", "available", "created_at" FROM `contacts`;--> statement-breakpoint
DROP TABLE `contacts`;--> statement-breakpoint
ALTER TABLE `__new_contacts` RENAME TO `contacts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `contacts_user_phone_unique` ON `contacts` (`user_id`,`phone`);--> statement-breakpoint
CREATE UNIQUE INDEX `contacts_user_email_unique` ON `contacts` (`user_id`,`email`);