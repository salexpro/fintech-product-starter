CREATE TABLE "transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"rail" text NOT NULL,
	"asset" text NOT NULL,
	"amount" numeric(38, 0) NOT NULL,
	"state" text NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"provider_reference" text,
	"failure_reason" text,
	"hold_id" text,
	"funding_source_id" text,
	"idempotency_key" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "transfers_kind_check" CHECK ("transfers"."kind" in ('deposit', 'withdrawal')),
	CONSTRAINT "transfers_rail_check" CHECK ("transfers"."rail" in ('bank', 'chain')),
	CONSTRAINT "transfers_state_check" CHECK (("transfers"."kind" = 'deposit' and "transfers"."state" in ('created', 'submitted', 'pending', 'settled', 'returned', 'failed', 'parked')) or ("transfers"."kind" = 'withdrawal' and "transfers"."state" in ('created', 'held', 'submitting', 'submitted', 'settled', 'rejected', 'failed', 'returned', 'parked'))),
	CONSTRAINT "transfers_rail_asset_check" CHECK (("transfers"."rail" = 'bank' and "transfers"."asset" = 'USD') or ("transfers"."rail" = 'chain' and "transfers"."asset" = 'ACUSD')),
	CONSTRAINT "transfers_amount_check" CHECK ("transfers"."amount" > 0),
	CONSTRAINT "transfers_attempt_check" CHECK ("transfers"."attempt" >= 0),
	CONSTRAINT "transfers_failure_reason_check" CHECK ("transfers"."failure_reason" is null or "transfers"."failure_reason" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "transfers_bank_source_check" CHECK ("transfers"."rail" <> 'bank' or "transfers"."funding_source_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_asset_assets_code_fk" FOREIGN KEY ("asset") REFERENCES "public"."assets"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "transfers_idempotency_key" ON "transfers" USING btree ("customer_id","idempotency_key") WHERE "transfers"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "transfers_customer_idx" ON "transfers" USING btree ("customer_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "transfers_due_idx" ON "transfers" USING btree ("next_attempt_at") WHERE "transfers"."next_attempt_at" is not null;--> statement-breakpoint
CREATE INDEX "transfers_state_idx" ON "transfers" USING btree ("state");