DROP INDEX `contacts_user_email_unique`;--> statement-breakpoint
ALTER TABLE `contacts` DROP COLUMN `email`;--> statement-breakpoint
ALTER TABLE `contacts` DROP COLUMN `invited_at`;