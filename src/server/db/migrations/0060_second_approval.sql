CREATE TABLE "approval_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"subject_version" integer,
	"payload" jsonb NOT NULL,
	"about_user_id" text NOT NULL,
	"customer_id" uuid,
	"asset" text,
	"amount" numeric(38, 0),
	"state" text DEFAULT 'pending' NOT NULL,
	"lapse_reason" text,
	"requested_by" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_by" text,
	"closed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "approval_requests_action_check" CHECK ("approval_requests"."action" in ('hold.release', 'transfer.resolve', 'travel_rule.approve', 'role.grant')),
	CONSTRAINT "approval_requests_state_check" CHECK ("approval_requests"."state" in ('pending', 'approved', 'declined', 'withdrawn', 'lapsed')),
	CONSTRAINT "approval_requests_subject_check" CHECK (("approval_requests"."action" in ('hold.release') and "approval_requests"."subject_type" in ('screening_hold')) or ("approval_requests"."action" in ('transfer.resolve') and "approval_requests"."subject_type" in ('transfer')) or ("approval_requests"."action" in ('travel_rule.approve') and "approval_requests"."subject_type" in ('travel_rule_record')) or ("approval_requests"."action" in ('role.grant') and "approval_requests"."subject_type" in ('user'))),
	CONSTRAINT "approval_requests_money_check" CHECK (num_nonnulls("approval_requests"."customer_id", "approval_requests"."asset", "approval_requests"."amount", "approval_requests"."subject_version") = case when "approval_requests"."action" = 'role.grant' then 0 else 4 end),
	CONSTRAINT "approval_requests_two_people_check" CHECK ("approval_requests"."state" <> 'approved' or ("approval_requests"."closed_by" is not null and "approval_requests"."closed_by" <> "approval_requests"."requested_by" and "approval_requests"."closed_by" <> "approval_requests"."about_user_id")),
	CONSTRAINT "approval_requests_own_money_check" CHECK ("approval_requests"."action" = 'role.grant' or "approval_requests"."requested_by" <> "approval_requests"."about_user_id"),
	CONSTRAINT "approval_requests_in_time_check" CHECK ("approval_requests"."state" <> 'approved' or "approval_requests"."closed_at" < "approval_requests"."expires_at"),
	CONSTRAINT "approval_requests_closed_check" CHECK (("approval_requests"."state" = 'pending') = ("approval_requests"."closed_at" is null) and ("approval_requests"."state" in ('pending', 'lapsed')) = ("approval_requests"."closed_by" is null) and ("approval_requests"."state" <> 'withdrawn' or "approval_requests"."closed_by" = "approval_requests"."requested_by") and ("approval_requests"."state" <> 'declined' or "approval_requests"."closed_by" <> "approval_requests"."requested_by")),
	CONSTRAINT "approval_requests_lapse_check" CHECK (("approval_requests"."state" = 'lapsed') = ("approval_requests"."lapse_reason" is not null) and ("approval_requests"."lapse_reason" is null or "approval_requests"."lapse_reason" in ('EXPIRED', 'SUBJECT_CHANGED')))
);
--> statement-breakpoint
ALTER TABLE "step_up_grants" DROP CONSTRAINT "step_up_grants_scope_check";--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_asset_assets_code_fk" FOREIGN KEY ("asset") REFERENCES "public"."assets"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_pending_key" ON "approval_requests" USING btree ("subject_type","subject_id") WHERE "approval_requests"."state" = 'pending';--> statement-breakpoint
CREATE INDEX "approval_requests_state_idx" ON "approval_requests" USING btree ("state","requested_at","id");--> statement-breakpoint
ALTER TABLE "step_up_grants" ADD CONSTRAINT "step_up_grants_scope_check" CHECK ("step_up_grants"."scope" in ('withdrawal:create', 'destination:add', 'api_key:create', 'api_key:rotate', 'security:change', 'ops:hold:release', 'ops:role:assign', 'ops:outbox:switch', 'ops:transfer:resolve', 'ops:order:resolve', 'ops:recon:resolve', 'ops:outbox:requeue', 'webhook:manage', 'passkey:add', 'ops:travel-rule:approve', 'ops:approval:decide'));
--> statement-breakpoint
SELECT attach_row_version('approval_requests');
--> statement-breakpoint

-- A request starts pending and names the user its customer record belongs
-- to. After that only its end can be written, once, and it is never
-- deleted. Written by hand: Drizzle does not model functions or triggers.
CREATE FUNCTION approval_requests_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' THEN
      RAISE EXCEPTION 'approval request % has to start pending', NEW.id
        USING ERRCODE = 'check_violation',
              CONSTRAINT = 'approval_requests_starts_pending';
    END IF;
    IF NEW.about_user_id IS DISTINCT FROM coalesce(
         (SELECT c.user_id FROM customers c WHERE c.id = NEW.customer_id),
         NEW.subject_id
       ) THEN
      RAISE EXCEPTION 'approval request % names the wrong user', NEW.id
        USING ERRCODE = 'check_violation',
              CONSTRAINT = 'approval_requests_about_user';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' OR OLD.state <> 'pending' THEN
    RAISE EXCEPTION 'approval request % cannot be changed', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - '{state,lapse_reason,closed_by,closed_at,version}'::text[])
     IS DISTINCT FROM
     (to_jsonb(OLD) - '{state,lapse_reason,closed_by,closed_at,version}'::text[]) THEN
    RAISE EXCEPTION 'what approval request % asks for cannot be changed', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER approval_requests_guard
  BEFORE INSERT OR UPDATE OR DELETE ON approval_requests
  FOR EACH ROW EXECUTE FUNCTION approval_requests_guard();
