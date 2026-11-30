CREATE TABLE "conversions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"usd_amount" numeric(38, 0) NOT NULL,
	"state" text DEFAULT 'locked' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"provider_ref" text,
	"reason_code" text,
	"idempotency_key" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversions_direction_check" CHECK ("conversions"."direction" in ('mint', 'burn')),
	CONSTRAINT "conversions_state_check" CHECK ("conversions"."state" in ('locked', 'submitted', 'confirmed', 'failed')),
	CONSTRAINT "conversions_usd_amount_check" CHECK ("conversions"."usd_amount" > 0),
	CONSTRAINT "conversions_attempt_check" CHECK ("conversions"."attempt" >= 0),
	CONSTRAINT "conversions_reason_code_check" CHECK ("conversions"."reason_code" is null or "conversions"."reason_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "conversions_provider_ref_check" CHECK ("conversions"."state" not in ('submitted', 'confirmed') or "conversions"."provider_ref" is not null)
);
--> statement-breakpoint
ALTER TABLE "conversions" ADD CONSTRAINT "conversions_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "conversions_customer_idempotency_key" ON "conversions" USING btree ("customer_id","idempotency_key") WHERE "conversions"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "conversions_customer_created_idx" ON "conversions" USING btree ("customer_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "conversions_due_idx" ON "conversions" USING btree ("next_attempt_at") WHERE "conversions"."state" = 'submitted';