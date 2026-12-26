CREATE TABLE "travel_rule_parties" (
	"transfer_id" uuid PRIMARY KEY NOT NULL,
	"originator_name" text,
	"recipient_name" text,
	"delete_after" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "travel_rule_records" (
	"transfer_id" uuid PRIMARY KEY NOT NULL,
	"customer_id" uuid NOT NULL,
	"state" text NOT NULL,
	"held_by" text NOT NULL,
	"provider_id" text,
	"provider_name" text,
	"recipient" text NOT NULL,
	"exchange_from" numeric(38, 0) NOT NULL,
	"control_from" numeric(38, 0) NOT NULL,
	"assessed_holder_id" text,
	"assessed_holder_name" text,
	"control_shown" boolean,
	"method" text,
	"review_reason" text,
	"review_at" timestamp with time zone,
	"decline_reason" text,
	"provider_reference" text,
	"steps" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"answer_due_at" timestamp with time zone,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"note" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "travel_rule_records_state_check" CHECK ("travel_rule_records"."state" in ('recorded', 'sent', 'in_review', 'satisfied', 'declined', 'cancelled')),
	CONSTRAINT "travel_rule_records_facts_check" CHECK ("travel_rule_records"."held_by" in ('provider', 'self_hosted') and "travel_rule_records"."recipient" in ('self', 'other') and ("travel_rule_records"."provider_id" is null or "travel_rule_records"."held_by" = 'provider') and ("travel_rule_records"."provider_id" is null) = ("travel_rule_records"."provider_name" is null)),
	CONSTRAINT "travel_rule_records_thresholds_check" CHECK ("travel_rule_records"."exchange_from" >= 0 and "travel_rule_records"."control_from" >= 0),
	CONSTRAINT "travel_rule_records_method_check" CHECK (("travel_rule_records"."state" = 'satisfied') = ("travel_rule_records"."method" is not null) and ("travel_rule_records"."method" is null or "travel_rule_records"."method" in ('hold_only', 'exchanged', 'control_shown', 'approved'))),
	CONSTRAINT "travel_rule_records_review_check" CHECK (("travel_rule_records"."state" <> 'in_review' or ("travel_rule_records"."review_reason" is not null and "travel_rule_records"."review_at" is not null)) and ("travel_rule_records"."review_reason" is null or "travel_rule_records"."review_reason" in ('HOLDER_MISMATCH', 'PROVIDER_NOT_REACHABLE', 'CONTROL_NOT_SHOWN', 'THIRD_PERSON_WALLET', 'ORIGINATOR_NAME_MISSING', 'CUSTOMER_NOT_PAYABLE', 'EXCHANGE_UNAVAILABLE', 'EXCHANGE_FAILED', 'NO_ANSWER'))),
	CONSTRAINT "travel_rule_records_declined_check" CHECK (("travel_rule_records"."state" <> 'declined' or num_nonnulls("travel_rule_records"."decline_reason", "travel_rule_records"."note") = 1) and ("travel_rule_records"."decline_reason" is null or "travel_rule_records"."decline_reason" in ('RECIPIENT_NOT_MATCHED', 'PROVIDER_DECLINED'))),
	CONSTRAINT "travel_rule_records_sent_check" CHECK ("travel_rule_records"."state" <> 'sent' or ("travel_rule_records"."provider_reference" is not null and "travel_rule_records"."next_attempt_at" is not null and "travel_rule_records"."answer_due_at" is not null)),
	CONSTRAINT "travel_rule_records_decided_check" CHECK (num_nulls("travel_rule_records"."decided_by", "travel_rule_records"."decided_at", "travel_rule_records"."note") in (0, 3) and ("travel_rule_records"."method" is null or ("travel_rule_records"."method" = 'approved') = ("travel_rule_records"."note" is not null)) and ("travel_rule_records"."note" is null or "travel_rule_records"."note" in ('DATA_SENT_ANOTHER_WAY', 'CONTROL_CONFIRMED', 'RECIPIENT_VERIFIED', 'DETAILS_NOT_CONFIRMED', 'PROVIDER_CANNOT_RECEIVE', 'CUSTOMER_REQUEST'))),
	CONSTRAINT "travel_rule_records_steps_check" CHECK ("travel_rule_records"."steps" >= 0)
);
--> statement-breakpoint
ALTER TABLE "mock_provider_records" DROP CONSTRAINT "mock_provider_records_kind_check";--> statement-breakpoint
ALTER TABLE "step_up_grants" DROP CONSTRAINT "step_up_grants_scope_check";--> statement-breakpoint
ALTER TABLE "transfers" DROP CONSTRAINT "transfers_state_check";--> statement-breakpoint
ALTER TABLE "withdrawal_destinations" ADD COLUMN "held_by" text;--> statement-breakpoint
ALTER TABLE "withdrawal_destinations" ADD COLUMN "provider_id" text;--> statement-breakpoint
ALTER TABLE "withdrawal_destinations" ADD COLUMN "provider_name" text;--> statement-breakpoint
ALTER TABLE "withdrawal_destinations" ADD COLUMN "recipient" text;--> statement-breakpoint
ALTER TABLE "withdrawal_destinations" ADD COLUMN "recipient_name" text;--> statement-breakpoint
ALTER TABLE "travel_rule_parties" ADD CONSTRAINT "travel_rule_parties_record_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."travel_rule_records"("transfer_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_rule_records" ADD CONSTRAINT "travel_rule_records_transfer_id_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_rule_records" ADD CONSTRAINT "travel_rule_records_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "travel_rule_parties_due_idx" ON "travel_rule_parties" USING btree ("delete_after") WHERE "travel_rule_parties"."delete_after" is not null;--> statement-breakpoint
CREATE INDEX "travel_rule_records_due_idx" ON "travel_rule_records" USING btree ("next_attempt_at") WHERE "travel_rule_records"."next_attempt_at" is not null;--> statement-breakpoint
CREATE INDEX "travel_rule_records_review_idx" ON "travel_rule_records" USING btree ("review_at","transfer_id") WHERE "travel_rule_records"."state" = 'in_review';--> statement-breakpoint
CREATE INDEX "travel_rule_records_created_idx" ON "travel_rule_records" USING btree ("created_at" DESC NULLS LAST,"transfer_id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "mock_provider_records" ADD CONSTRAINT "mock_provider_records_kind_check" CHECK ("mock_provider_records"."kind" in ('kyc', 'kyb', 'screening', 'rails', 'custody', 'issuer', 'broker', 'marketData', 'statements', 'travelRule'));--> statement-breakpoint
ALTER TABLE "step_up_grants" ADD CONSTRAINT "step_up_grants_scope_check" CHECK ("step_up_grants"."scope" in ('withdrawal:create', 'destination:add', 'api_key:create', 'api_key:rotate', 'security:change', 'ops:hold:release', 'ops:role:assign', 'ops:outbox:switch', 'ops:transfer:resolve', 'ops:order:resolve', 'ops:recon:resolve', 'ops:outbox:requeue', 'webhook:manage', 'passkey:add', 'ops:travel-rule:approve'));--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_state_check" CHECK (("transfers"."kind" = 'deposit' and "transfers"."state" in ('created', 'submitted', 'pending', 'settled', 'returned', 'failed', 'parked')) or ("transfers"."kind" = 'withdrawal' and "transfers"."state" in ('created', 'held', 'exchanging', 'submitting', 'submitted', 'settled', 'rejected', 'failed', 'returned', 'parked')));--> statement-breakpoint
ALTER TABLE "withdrawal_destinations" ADD CONSTRAINT "withdrawal_destinations_details_check" CHECK ((num_nonnulls("withdrawal_destinations"."held_by", "withdrawal_destinations"."recipient", "withdrawal_destinations"."provider_id", "withdrawal_destinations"."provider_name", "withdrawal_destinations"."recipient_name") = 0) or ("withdrawal_destinations"."held_by" is not null and "withdrawal_destinations"."recipient" is not null and "withdrawal_destinations"."held_by" in ('provider', 'self_hosted') and "withdrawal_destinations"."recipient" in ('self', 'other') and ("withdrawal_destinations"."provider_id" is null or "withdrawal_destinations"."held_by" = 'provider') and ("withdrawal_destinations"."provider_id" is null) = ("withdrawal_destinations"."provider_name" is null) and case "withdrawal_destinations"."recipient" when 'other' then "withdrawal_destinations"."recipient_name" is not null or "withdrawal_destinations"."removed_at" is not null else "withdrawal_destinations"."recipient_name" is null end));
--> statement-breakpoint
-- A record carries a version that a reviewer's decision is checked
-- against (rowVersion() in src/server/db/schema/columns.ts, and the
-- trigger of 0018_row_version). Written by hand: Drizzle does not model
-- triggers.
SELECT attach_row_version('travel_rule_records');
