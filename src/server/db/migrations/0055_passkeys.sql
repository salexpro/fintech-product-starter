CREATE TABLE "auth_passkey" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text DEFAULT 'Passkey' NOT NULL,
	"public_key" text NOT NULL,
	"user_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"counter" bigint NOT NULL,
	"device_type" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"transports" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"aaguid" text,
	CONSTRAINT "auth_passkey_name_check" CHECK (char_length("auth_passkey"."name") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "auth_passkey_challenge" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"challenge" text NOT NULL,
	"purpose" text NOT NULL,
	"user_id" text NOT NULL,
	"session_id" text NOT NULL,
	"scope" text,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_passkey_challenge_purpose_check" CHECK ("auth_passkey_challenge"."purpose" in ('enrol', 'step_up')),
	CONSTRAINT "auth_passkey_challenge_scope_check" CHECK (("auth_passkey_challenge"."purpose" = 'step_up') = ("auth_passkey_challenge"."scope" is not null))
);
--> statement-breakpoint
ALTER TABLE "step_up_grants" DROP CONSTRAINT "step_up_grants_scope_check";--> statement-breakpoint
ALTER TABLE "step_up_grants" DROP CONSTRAINT "step_up_grants_method_check";--> statement-breakpoint
ALTER TABLE "auth_passkey" ADD CONSTRAINT "auth_passkey_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_passkey_challenge" ADD CONSTRAINT "auth_passkey_challenge_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_passkey_challenge" ADD CONSTRAINT "auth_passkey_challenge_session_id_auth_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."auth_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_passkey_user_idx" ON "auth_passkey" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_passkey_credential_key" ON "auth_passkey" USING btree ("credential_id");--> statement-breakpoint
CREATE INDEX "auth_passkey_challenge_user_idx" ON "auth_passkey_challenge" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_passkey_challenge_session_idx" ON "auth_passkey_challenge" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "auth_passkey_challenge_expires_idx" ON "auth_passkey_challenge" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "step_up_grants" ADD CONSTRAINT "step_up_grants_scope_check" CHECK ("step_up_grants"."scope" in ('withdrawal:create', 'destination:add', 'api_key:create', 'api_key:rotate', 'security:change', 'ops:hold:release', 'ops:role:assign', 'ops:outbox:switch', 'ops:transfer:resolve', 'ops:order:resolve', 'ops:outbox:requeue', 'webhook:manage', 'passkey:add'));--> statement-breakpoint
ALTER TABLE "step_up_grants" ADD CONSTRAINT "step_up_grants_method_check" CHECK ("step_up_grants"."method" in ('totp', 'provider', 'passkey'));