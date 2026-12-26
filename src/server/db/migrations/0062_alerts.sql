CREATE TABLE "alert_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "alert_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"alert_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "alert_messages_kind_check" CHECK ("alert_messages"."kind" in ('opened', 'reminder', 'closed')),
	CONSTRAINT "alert_messages_attempts_check" CHECK ("alert_messages"."attempts" >= 0),
	CONSTRAINT "alert_messages_last_error_check" CHECK ("alert_messages"."last_error" is null or "alert_messages"."last_error" ~ '^[A-Z][A-Z0-9_]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "alert_watch" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"watching_since" timestamp with time zone NOT NULL,
	"checked_at" timestamp with time zone,
	"next_check_at" timestamp with time zone NOT NULL,
	"scheduled_run_at" timestamp with time zone,
	"ledger_proven_at" timestamp with time zone,
	"ledger_adds_up" boolean DEFAULT true NOT NULL,
	"heartbeat_at" timestamp with time zone,
	CONSTRAINT "alert_watch_singleton_check" CHECK ("alert_watch"."singleton")
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"check_name" text NOT NULL,
	"subject" text NOT NULL,
	"facts" jsonb NOT NULL,
	"since" timestamp with time zone,
	"opened_at" timestamp with time zone NOT NULL,
	"clear_since" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"taken_by" text,
	"taken_at" timestamp with time zone,
	"remind_at" timestamp with time zone NOT NULL,
	"told_size" integer,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "alerts_check_name_check" CHECK ("alerts"."check_name" in ('work_stopped', 'job_failing', 'work_behind', 'schedule_late', 'flow_quiet', 'ledger_off', 'ledger_unproven', 'work_failed', 'money_waiting', 'statements_late')),
	CONSTRAINT "alerts_subject_check" CHECK ("alerts"."subject" ~ '^[a-z][a-z0-9_.:]{0,159}$'),
	CONSTRAINT "alerts_taken_check" CHECK (("alerts"."taken_by" is null) = ("alerts"."taken_at" is null)),
	CONSTRAINT "alerts_closed_check" CHECK ("alerts"."closed_at" is null or "alerts"."closed_at" >= "alerts"."opened_at")
);
--> statement-breakpoint
CREATE TABLE "failing_jobs" (
	"name" text PRIMARY KEY NOT NULL,
	"since" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mock_provider_records" DROP CONSTRAINT "mock_provider_records_kind_check";--> statement-breakpoint
ALTER TABLE "conversions" ADD COLUMN "confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "alert_messages" ADD CONSTRAINT "alert_messages_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alert_messages_once_key" ON "alert_messages" USING btree ("alert_id","kind") WHERE "alert_messages"."kind" <> 'reminder';--> statement-breakpoint
CREATE INDEX "alert_messages_alert_idx" ON "alert_messages" USING btree ("alert_id","id");--> statement-breakpoint
CREATE INDEX "alert_messages_unsent_idx" ON "alert_messages" USING btree ("id") WHERE "alert_messages"."sent_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_open_key" ON "alerts" USING btree ("check_name","subject") WHERE "alerts"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "alerts_closed_idx" ON "alerts" USING btree ("closed_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "alerts"."closed_at" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversions_confirmed_idx" ON "conversions" USING btree (coalesce("confirmed_at", "updated_at")) WHERE "conversions"."state" = 'confirmed';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "order_fills_created_idx" ON "order_fills" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transfers_settled_idx" ON "transfers" USING btree ("settled_at") WHERE "transfers"."settled_at" is not null;--> statement-breakpoint
ALTER TABLE "mock_provider_records" ADD CONSTRAINT "mock_provider_records_kind_check" CHECK ("mock_provider_records"."kind" in ('kyc', 'kyb', 'screening', 'rails', 'custody', 'issuer', 'broker', 'marketData', 'statements', 'travelRule', 'alerts'));
--> statement-breakpoint
-- Written by hand.
SELECT attach_row_version('alerts');
