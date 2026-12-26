CREATE TABLE "customer_levels" (
	"customer_id" uuid PRIMARY KEY NOT NULL,
	"level" text NOT NULL,
	"note" text NOT NULL,
	"set_by" text NOT NULL,
	"set_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "customer_levels_level_check" CHECK ("customer_levels"."level" in ('new', 'standard', 'raised')),
	CONSTRAINT "customer_levels_note_check" CHECK ("customer_levels"."note" in ('FUNDS_CONFIRMED', 'LONG_HISTORY', 'CUSTOMER_REQUEST', 'UNUSUAL_ACTIVITY', 'REVIEW_OVERDUE'))
);
--> statement-breakpoint
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_action_check";--> statement-breakpoint
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_subject_check";--> statement-breakpoint
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_money_check";--> statement-breakpoint
ALTER TABLE "step_up_grants" DROP CONSTRAINT "step_up_grants_scope_check";--> statement-breakpoint
ALTER TABLE "customer_levels" ADD CONSTRAINT "customer_levels_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_operator_at_idx" ON "audit_log" USING btree ("actor_id","at") WHERE "audit_log"."actor_type" = 'operator';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transfers_uncleared_idx" ON "transfers" USING btree ("customer_id","settled_at") WHERE "transfers"."kind" = 'deposit' and "transfers"."state" not in ('failed', 'returned');--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_action_check" CHECK ("approval_requests"."action" in ('hold.release', 'transfer.resolve', 'travel_rule.approve', 'role.grant', 'level.raise'));--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_subject_check" CHECK (("approval_requests"."action" in ('hold.release') and "approval_requests"."subject_type" in ('screening_hold')) or ("approval_requests"."action" in ('transfer.resolve') and "approval_requests"."subject_type" in ('transfer')) or ("approval_requests"."action" in ('travel_rule.approve') and "approval_requests"."subject_type" in ('travel_rule_record')) or ("approval_requests"."action" in ('role.grant') and "approval_requests"."subject_type" in ('user')) or ("approval_requests"."action" in ('level.raise') and "approval_requests"."subject_type" in ('customer')));--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_money_check" CHECK (num_nonnulls("approval_requests"."customer_id", "approval_requests"."subject_version") = case when "approval_requests"."action" = 'role.grant' then 0 else 2 end and num_nonnulls("approval_requests"."asset", "approval_requests"."amount") = case when "approval_requests"."action" in ('role.grant', 'level.raise') then 0 else 2 end);--> statement-breakpoint
ALTER TABLE "step_up_grants" ADD CONSTRAINT "step_up_grants_scope_check" CHECK ("step_up_grants"."scope" in ('withdrawal:create', 'destination:add', 'api_key:create', 'api_key:rotate', 'security:change', 'ops:hold:release', 'ops:role:assign', 'ops:outbox:switch', 'ops:transfer:resolve', 'ops:order:resolve', 'ops:recon:resolve', 'ops:outbox:requeue', 'webhook:manage', 'passkey:add', 'ops:travel-rule:approve', 'ops:approval:decide', 'ops:limits:change'));
--> statement-breakpoint
-- Written by hand.
SELECT attach_row_version('customer_levels');
