CREATE TABLE "state_transitions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "state_transitions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"aggregate_type" text NOT NULL,
	"aggregate_id" text NOT NULL,
	"from_state" text,
	"to_state" text NOT NULL,
	"reason" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "state_transitions_actor_type_check" CHECK ("state_transitions"."actor_type" in ('user', 'operator', 'api_key', 'system')),
	CONSTRAINT "state_transitions_reason_check" CHECK ("state_transitions"."reason" is null or "state_transitions"."reason" ~ '^[A-Z][A-Z0-9_]{0,63}$')
);
--> statement-breakpoint
CREATE INDEX "state_transitions_aggregate_idx" ON "state_transitions" USING btree ("aggregate_type","aggregate_id","id");