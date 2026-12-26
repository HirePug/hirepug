CREATE TABLE "job_member" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_member" ADD CONSTRAINT "job_member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_member" ADD CONSTRAINT "job_member_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_member" ADD CONSTRAINT "job_member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_member_job_id_user_id_index" ON "job_member" USING btree ("job_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_member_lead_index" ON "job_member" USING btree ("job_id") WHERE "job_member"."role" = 'lead';--> statement-breakpoint
CREATE INDEX "job_member_organization_id_user_id_index" ON "job_member" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "job_member_user_id_index" ON "job_member" USING btree ("user_id");--> statement-breakpoint
-- Everyone keeps seeing every job there is. Its creator leads it, or the owner
-- who has been there longest when the creator is not on the team any more.
INSERT INTO "job_member" ("organization_id", "job_id", "user_id", "role")
SELECT "member"."organization_id", "job"."id", "member"."user_id",
	CASE WHEN "member"."user_id" = coalesce(
		(SELECT "creator"."user_id" FROM "member" "creator"
			WHERE "creator"."organization_id" = "job"."organization_id"
				AND "creator"."user_id" = "job"."created_by"),
		(SELECT "owner"."user_id" FROM "member" "owner"
			WHERE "owner"."organization_id" = "job"."organization_id"
				AND "owner"."role" = 'owner'
			ORDER BY "owner"."created_at", "owner"."id" LIMIT 1)
	) THEN 'lead' ELSE 'full_access' END
FROM "job"
INNER JOIN "member" ON "member"."organization_id" = "job"."organization_id";
