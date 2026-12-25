CREATE TABLE "source" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"system" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "application" ADD COLUMN "source_id" uuid;--> statement-breakpoint
ALTER TABLE "source" ADD CONSTRAINT "source_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "source_organization_id_name_index" ON "source" USING btree ("organization_id",lower("name"));--> statement-breakpoint
ALTER TABLE "application" ADD CONSTRAINT "application_source_id_source_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."source"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_source_id_index" ON "application" USING btree ("source_id");--> statement-breakpoint
-- Every company that exists gets the seven sources that a new one starts with.
INSERT INTO "source" ("organization_id", "name", "system")
SELECT "organization"."id", "start"."name", "start"."system"
FROM "organization" CROSS JOIN (VALUES
	('Careers page', 'careers_page'),
	('Widget', 'embed'),
	('LinkedIn', NULL),
	('GitHub', NULL),
	('Indeed', NULL),
	('Referral', NULL),
	('Event', NULL)
) AS "start"("name", "system");--> statement-breakpoint
-- "manual" gets no source, which people see as "Added by the team", as before.
UPDATE "application" SET
	"origin" = CASE WHEN "application"."source" IN ('careers_page', 'embed') THEN 'applied' ELSE 'sourced' END,
	"source_id" = (
		SELECT "own"."id" FROM "source" AS "own"
		WHERE "own"."organization_id" = "application"."organization_id"
			AND "own"."name" = CASE "application"."source"
				WHEN 'careers_page' THEN 'Careers page'
				WHEN 'embed' THEN 'Widget'
				WHEN 'referral' THEN 'Referral'
			END
	);--> statement-breakpoint
ALTER TABLE "application" ALTER COLUMN "origin" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "application" DROP COLUMN "source";