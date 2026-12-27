ALTER TABLE "email_message" ADD COLUMN "note_id" uuid;--> statement-breakpoint
ALTER TABLE "email_message" ADD CONSTRAINT "email_message_note_id_note_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."note"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_message_note_id_index" ON "email_message" USING btree ("note_id");