CREATE TABLE "screening_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"reason" text NOT NULL,
	"provider_reference" text,
	"direction" text NOT NULL,
	"asset" text NOT NULL,
	"amount" numeric(38, 0) NOT NULL,
	"counterparty_kind" text,
	"counterparty_reference" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"decided_by" text,
	"decided_at" timestamp (3) with time zone,
	"note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "screening_holds_state_check" CHECK ("screening_holds"."state" in ('open', 'released', 'rejected')),
	CONSTRAINT "screening_holds_subject_type_check" CHECK ("screening_holds"."subject_type" in ('transfer')),
	CONSTRAINT "screening_holds_direction_check" CHECK ("screening_holds"."direction" in ('in', 'out')),
	CONSTRAINT "screening_holds_reason_check" CHECK ("screening_holds"."reason" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "screening_holds_amount_check" CHECK ("screening_holds"."amount" > 0),
	CONSTRAINT "screening_holds_counterparty_check" CHECK (("screening_holds"."counterparty_kind" is null) = ("screening_holds"."counterparty_reference" is null)),
	CONSTRAINT "screening_holds_counterparty_kind_check" CHECK ("screening_holds"."counterparty_kind" is null or "screening_holds"."counterparty_kind" in ('bank_account', 'chain_address')),
	CONSTRAINT "screening_holds_decision_check" CHECK (("screening_holds"."state" = 'open') = ("screening_holds"."decided_by" is null) and ("screening_holds"."state" = 'open') = ("screening_holds"."decided_at" is null)),
	CONSTRAINT "screening_holds_note_check" CHECK (("screening_holds"."state" = 'rejected') = ("screening_holds"."note" is not null)),
	CONSTRAINT "screening_holds_note_value_check" CHECK ("screening_holds"."note" is null or "screening_holds"."note" in ('CONFIRMED_MATCH', 'SUSPECTED_FRAUD', 'COUNTERPARTY_NOT_VERIFIED', 'CUSTOMER_REQUEST', 'OUTSIDE_POLICY'))
);
--> statement-breakpoint
ALTER TABLE "screening_holds" ADD CONSTRAINT "screening_holds_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screening_holds" ADD CONSTRAINT "screening_holds_asset_assets_code_fk" FOREIGN KEY ("asset") REFERENCES "public"."assets"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "screening_holds_one_open_per_subject" ON "screening_holds" USING btree ("subject_type","subject_id") WHERE "screening_holds"."state" = 'open';--> statement-breakpoint
CREATE INDEX "screening_holds_subject_idx" ON "screening_holds" USING btree ("subject_type","subject_id","created_at");--> statement-breakpoint
CREATE INDEX "screening_holds_open_idx" ON "screening_holds" USING btree ("created_at","id") WHERE "screening_holds"."state" = 'open';--> statement-breakpoint
CREATE INDEX "screening_holds_decided_idx" ON "screening_holds" USING btree ("decided_at","id") WHERE "screening_holds"."state" <> 'open';