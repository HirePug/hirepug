ALTER TABLE "email_message" ADD COLUMN "direction" text DEFAULT 'out' NOT NULL;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "in_reply_to" text;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "from_address" text;--> statement-breakpoint
ALTER TABLE "email_message" ADD COLUMN "from_name" text;--> statement-breakpoint
CREATE UNIQUE INDEX "email_message_message_id_organization_id_index" ON "email_message" USING btree ("message_id","organization_id");