ALTER TABLE "email_message" ADD COLUMN "send_as" uuid;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "confirmation_template_id" uuid;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "email_signature" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_send_as_user_id_fk" FOREIGN KEY ("send_as") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job" ADD CONSTRAINT "job_confirmation_template_id_email_template_id_fk" FOREIGN KEY ("confirmation_template_id") REFERENCES "public"."email_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_confirmation_template_id_index" ON "job" USING btree ("confirmation_template_id");