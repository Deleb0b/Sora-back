ALTER TABLE `contacts` ADD `telegram_chat_id` text;--> statement-breakpoint
ALTER TABLE `contacts` ADD `telegram_link_token` text;--> statement-breakpoint
ALTER TABLE `contacts` ADD `telegram_linked_at` text;--> statement-breakpoint
CREATE UNIQUE INDEX `contacts_telegram_link_token_unique` ON `contacts` (`telegram_link_token`);--> statement-breakpoint
CREATE INDEX `contacts_telegram_chat_idx` ON `contacts` (`telegram_chat_id`);