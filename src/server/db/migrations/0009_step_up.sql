CREATE TABLE "step_up_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text NOT NULL,
	"scope" text NOT NULL,
	"method" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"single_use" boolean NOT NULL,
	"consumed_at" timestamp with time zone,
	"evidence_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "step_up_grants_scope_check" CHECK ("step_up_grants"."scope" in ('withdrawal:create', 'destination:add', 'api_key:create', 'api_key:rotate', 'security:change', 'ops:hold:release', 'ops:role:assign', 'ops:outbox:switch')),
	CONSTRAINT "step_up_grants_method_check" CHECK ("step_up_grants"."method" in ('totp', 'provider')),
	CONSTRAINT "step_up_grants_window_check" CHECK ("step_up_grants"."expires_at" > "step_up_grants"."verified_at"),
	CONSTRAINT "step_up_grants_consumed_check" CHECK ("step_up_grants"."consumed_at" is null or "step_up_grants"."single_use")
);
--> statement-breakpoint
CREATE INDEX "step_up_grants_lookup_idx" ON "step_up_grants" USING btree ("user_id","session_id","scope","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "step_up_grants_evidence_key" ON "step_up_grants" USING btree ("user_id","method","evidence_ref") WHERE "step_up_grants"."evidence_ref" is not null;--> statement-breakpoint
CREATE INDEX "step_up_grants_expires_idx" ON "step_up_grants" USING btree ("expires_at");