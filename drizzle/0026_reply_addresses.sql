ALTER TABLE "application" ADD COLUMN "reply_token" text;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "message_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "application_reply_token_index" ON "application" USING btree ("reply_token") WHERE "application"."reply_token" is not null;