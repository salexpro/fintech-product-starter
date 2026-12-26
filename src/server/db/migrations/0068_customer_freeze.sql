ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_action_check";--> statement-breakpoint
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_subject_check";--> statement-breakpoint
ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_money_check";--> statement-breakpoint
ALTER TABLE "demo_journeys" DROP CONSTRAINT "demo_journeys_record_type_check";--> statement-breakpoint
ALTER TABLE "step_up_grants" DROP CONSTRAINT "step_up_grants_scope_check";--> statement-breakpoint
DROP INDEX "approval_requests_pending_key";--> statement-breakpoint
ALTER TABLE "conversions" ADD COLUMN "customer_freezes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "freezes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "customer_freezes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "transfers" ADD COLUMN "customer_freezes" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_pending_key" ON "approval_requests" USING btree ("action","subject_id") WHERE "approval_requests"."state" = 'pending';--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_action_check" CHECK ("approval_requests"."action" in ('hold.release', 'transfer.resolve', 'travel_rule.approve', 'role.grant', 'level.raise', 'customer.unfreeze'));--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_subject_check" CHECK (("approval_requests"."action" in ('hold.release') and "approval_requests"."subject_type" in ('screening_hold')) or ("approval_requests"."action" in ('transfer.resolve') and "approval_requests"."subject_type" in ('transfer')) or ("approval_requests"."action" in ('travel_rule.approve') and "approval_requests"."subject_type" in ('travel_rule_record')) or ("approval_requests"."action" in ('role.grant') and "approval_requests"."subject_type" in ('user')) or ("approval_requests"."action" in ('level.raise') and "approval_requests"."subject_type" in ('customer')) or ("approval_requests"."action" in ('customer.unfreeze') and "approval_requests"."subject_type" in ('customer')));--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_money_check" CHECK (num_nonnulls("approval_requests"."customer_id", "approval_requests"."subject_version") = case when "approval_requests"."action" = 'role.grant' then 0 else 2 end and num_nonnulls("approval_requests"."asset", "approval_requests"."amount") = case when "approval_requests"."action" in ('role.grant', 'level.raise', 'customer.unfreeze') then 0 else 2 end);--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_freezes_check" CHECK ("customers"."freezes" >= 0);--> statement-breakpoint
ALTER TABLE "demo_journeys" ADD CONSTRAINT "demo_journeys_record_type_check" CHECK ("demo_journeys"."record_type" in ('transfer', 'order', 'conversion', 'kyc_application', 'kyb_application', 'customer', 'api_key', 'webhook_endpoint'));--> statement-breakpoint
ALTER TABLE "step_up_grants" ADD CONSTRAINT "step_up_grants_scope_check" CHECK ("step_up_grants"."scope" in ('withdrawal:create', 'destination:add', 'api_key:create', 'api_key:rotate', 'security:change', 'ops:hold:release', 'ops:role:assign', 'ops:outbox:switch', 'ops:transfer:resolve', 'ops:order:resolve', 'ops:recon:resolve', 'ops:outbox:requeue', 'webhook:manage', 'passkey:add', 'ops:travel-rule:approve', 'ops:approval:decide', 'ops:limits:change', 'ops:customer:freeze', 'ops:customer:unfreeze'));
--> statement-breakpoint

-- Written by hand from here on: Drizzle generates no update of data and
-- does not model triggers. The update comes before the trigger, so every
-- customer starts at version 1.
--
-- An account that is restricted already was frozen once. What it has on
-- its way was asked for before, since a restricted account asks for
-- nothing. So it waits for a person too when the account goes on.
UPDATE "customers" SET "freezes" = 1 WHERE "status" = 'restricted';
--> statement-breakpoint
-- People act on a customer, so the row carries a version (0018).
SELECT attach_row_version('customers');
