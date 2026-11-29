CREATE TABLE "ledger_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"normal_side" text NOT NULL,
	"allow_negative" boolean DEFAULT false NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_accounts_code_unique" UNIQUE("code"),
	CONSTRAINT "ledger_accounts_rules_key" UNIQUE("id","kind","allow_negative"),
	CONSTRAINT "ledger_accounts_kind_check" CHECK ("ledger_accounts"."kind" in ('customer', 'platform')),
	CONSTRAINT "ledger_accounts_normal_side_check" CHECK ("ledger_accounts"."normal_side" in ('debit', 'credit')),
	CONSTRAINT "ledger_accounts_code_check" CHECK ("ledger_accounts"."code" ~ '^(cust|plat):[a-z0-9][a-z0-9_-]{0,62}$'),
	CONSTRAINT "ledger_accounts_customer_rules_check" CHECK ("ledger_accounts"."kind" <> 'customer' or ("ledger_accounts"."normal_side" = 'credit' and not "ledger_accounts"."allow_negative"))
);
--> statement-breakpoint
CREATE TABLE "ledger_balances" (
	"account_id" uuid NOT NULL,
	"asset" text NOT NULL,
	"bucket" text NOT NULL,
	"account_kind" text NOT NULL,
	"allow_negative" boolean NOT NULL,
	"amount" numeric(38, 0) DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_balances_account_id_asset_bucket_pk" PRIMARY KEY("account_id","asset","bucket"),
	CONSTRAINT "ledger_balances_bucket_check" CHECK ("ledger_balances"."bucket" in ('available', 'locked', 'reserved', 'due', 'pending', 'circulation')),
	CONSTRAINT "ledger_balances_customer_not_negative_check" CHECK ("ledger_balances"."account_kind" <> 'customer' or "ledger_balances"."amount" >= 0),
	CONSTRAINT "ledger_balances_platform_floor_check" CHECK ("ledger_balances"."account_kind" <> 'platform' or "ledger_balances"."allow_negative" or "ledger_balances"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ledger_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"journal_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"asset" text NOT NULL,
	"bucket" text NOT NULL,
	"direction" text NOT NULL,
	"amount" numeric(38, 0) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entries_journal_line_key" UNIQUE("journal_id","account_id","asset","bucket"),
	CONSTRAINT "ledger_entries_bucket_check" CHECK ("ledger_entries"."bucket" in ('available', 'locked', 'reserved', 'due', 'pending', 'circulation')),
	CONSTRAINT "ledger_entries_direction_check" CHECK ("ledger_entries"."direction" in ('debit', 'credit')),
	CONSTRAINT "ledger_entries_amount_check" CHECK ("ledger_entries"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_journals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"reference" text NOT NULL,
	"uniq_hash" text NOT NULL,
	"reverses_journal_id" uuid,
	"memo" text,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_journals_uniq_hash_unique" UNIQUE("uniq_hash"),
	CONSTRAINT "ledger_journals_reverses_journal_id_unique" UNIQUE("reverses_journal_id"),
	CONSTRAINT "ledger_journals_kind_reference_key" UNIQUE("kind","reference"),
	CONSTRAINT "ledger_journals_uniq_hash_check" CHECK ("ledger_journals"."uniq_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "ledger_journals_not_self_reversing_check" CHECK ("ledger_journals"."reverses_journal_id" <> "ledger_journals"."id")
);
--> statement-breakpoint
ALTER TABLE "ledger_balances" ADD CONSTRAINT "ledger_balances_asset_assets_code_fk" FOREIGN KEY ("asset") REFERENCES "public"."assets"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_balances" ADD CONSTRAINT "ledger_balances_account_rules_fk" FOREIGN KEY ("account_id","account_kind","allow_negative") REFERENCES "public"."ledger_accounts"("id","kind","allow_negative") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_journal_id_ledger_journals_id_fk" FOREIGN KEY ("journal_id") REFERENCES "public"."ledger_journals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_asset_assets_code_fk" FOREIGN KEY ("asset") REFERENCES "public"."assets"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_journals" ADD CONSTRAINT "ledger_journals_reverses_journal_id_ledger_journals_id_fk" FOREIGN KEY ("reverses_journal_id") REFERENCES "public"."ledger_journals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ledger_entries_account_idx" ON "ledger_entries" USING btree ("account_id","asset","bucket");