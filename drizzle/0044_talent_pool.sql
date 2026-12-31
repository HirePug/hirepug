ALTER TABLE "candidate" ADD COLUMN "pooled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "candidate" ADD COLUMN "pooled_by" uuid;--> statement-breakpoint
ALTER TABLE "candidate" ADD CONSTRAINT "candidate_pooled_by_user_id_fk" FOREIGN KEY ("pooled_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;