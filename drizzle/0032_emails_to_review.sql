ALTER TABLE "email_message" ADD COLUMN "candidate_id" uuid;--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_candidate_id_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidate"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "candidate_email_index" ON "candidate" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "email_message_candidate_id_index" ON "email_message" USING btree ("candidate_id");