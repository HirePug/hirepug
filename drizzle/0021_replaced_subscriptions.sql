CREATE TABLE "replaced_subscription" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"plan" text NOT NULL,
	"interval" text NOT NULL,
	"was_running" boolean NOT NULL,
	"canceled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "provider_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription" ADD COLUMN "has_run" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "replaced_subscription" ADD CONSTRAINT "replaced_subscription_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "replaced_subscription_organization_id_index" ON "replaced_subscription" USING btree ("organization_id");