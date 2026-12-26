CREATE TABLE "auth_backup_code" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"salt" text NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "auth_password_link" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"request_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"tries" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_password_link_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "auth_password_link_token_hash_check" CHECK ("auth_password_link"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "auth_password_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_recovered_session" (
	"session_id" text PRIMARY KEY NOT NULL,
	"new_secret" text,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_recoveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"email" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"holds_until" timestamp with time zone NOT NULL,
	CONSTRAINT "account_recoveries_kind_check" CHECK ("account_recoveries"."kind" in ('backup_code', 'new_password', 'new_authenticator', 'second_factor_removed')),
	CONSTRAINT "account_recoveries_hold_check" CHECK ("account_recoveries"."holds_until" > "account_recoveries"."at")
);
--> statement-breakpoint
ALTER TABLE "step_up_grants" DROP CONSTRAINT "step_up_grants_scope_check";--> statement-breakpoint
ALTER TABLE "auth_backup_code" ADD CONSTRAINT "auth_backup_code_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_recovered_session" ADD CONSTRAINT "auth_recovered_session_session_id_auth_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."auth_session"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "auth_backup_code_key" ON "auth_backup_code" USING btree ("user_id","hash");--> statement-breakpoint
CREATE INDEX "auth_password_link_user_idx" ON "auth_password_link" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_password_link_expires_idx" ON "auth_password_link" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "account_recoveries_hold_idx" ON "account_recoveries" USING btree ("user_id","holds_until");--> statement-breakpoint
CREATE INDEX "account_recoveries_at_idx" ON "account_recoveries" USING btree ("at");--> statement-breakpoint
ALTER TABLE "step_up_grants" ADD CONSTRAINT "step_up_grants_scope_check" CHECK ("step_up_grants"."scope" in ('withdrawal:create', 'destination:add', 'api_key:create', 'api_key:rotate', 'security:change', 'ops:hold:release', 'ops:role:assign', 'ops:outbox:switch', 'ops:transfer:resolve', 'ops:order:resolve', 'ops:recon:resolve', 'ops:outbox:requeue', 'webhook:manage', 'passkey:add', 'ops:travel-rule:approve', 'ops:approval:decide', 'ops:limits:change', 'ops:customer:freeze', 'ops:customer:unfreeze', 'backup_codes:renew'));