ALTER TABLE "email_message" ADD COLUMN "scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "draft" jsonb;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "unsent_reason" text;