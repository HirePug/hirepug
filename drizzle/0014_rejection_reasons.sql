CREATE TABLE "rejection_reason" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application" RENAME COLUMN "rejected_reason" TO "rejected_details";--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN "rejected_reason_id" uuid;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "rejection_reasons_added" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "rejection_reason" ADD CONSTRAINT "rejection_reason_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rejection_reason_organization_id_name_index" ON "rejection_reason" USING btree ("organization_id",lower("name"));--> statement-breakpoint
ALTER TABLE "application" ADD CONSTRAINT "application_rejected_reason_id_rejection_reason_id_fk" FOREIGN KEY ("rejected_reason_id") REFERENCES "public"."rejection_reason"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_rejected_reason_id_index" ON "application" USING btree ("rejected_reason_id");--> statement-breakpoint
-- Every company that exists gets the seven reasons that were fixed in the code.
INSERT INTO "rejection_reason" ("organization_id", "name", "position")
SELECT "organization"."id", "reason"."name", "reason"."position" - 1
FROM "organization" CROSS JOIN unnest(ARRAY[
	'Not enough experience',
	'Missing skills',
	'Salary expectations',
	'Location or availability',
	'Another candidate was chosen',
	'No response',
	'Other'
]) WITH ORDINALITY AS "reason"("name", "position");--> statement-breakpoint
UPDATE "organization" SET "rejection_reasons_added" = true;--> statement-breakpoint
-- "Reason" becomes a link, and "Reason: details" a link and the details. Any
-- other text was typed by hand and stays as it is.
UPDATE "application" SET
	"rejected_reason_id" = "reason"."id",
	"rejected_details" = CASE
		WHEN "application"."rejected_details" = "reason"."name" THEN NULL
		ELSE substr("application"."rejected_details", length("reason"."name") + 3)
	END
FROM "rejection_reason" AS "reason"
WHERE "reason"."organization_id" = "application"."organization_id"
	AND ("application"."rejected_details" = "reason"."name"
		OR starts_with("application"."rejected_details", "reason"."name" || ': '));
