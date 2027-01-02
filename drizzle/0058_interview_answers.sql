ALTER TABLE "interview" ADD COLUMN "candidate_rsvp" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "interview" ADD COLUMN "candidate_rsvp_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "rsvps_in_app" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "member" ADD COLUMN "rsvp_emails" boolean DEFAULT true NOT NULL;