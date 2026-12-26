CREATE TABLE "external_statement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"statement_id" uuid NOT NULL,
	"source" text NOT NULL,
	"provider_line_id" text NOT NULL,
	"direction" text NOT NULL,
	"amount" numeric(38, 0) NOT NULL,
	"kind" text NOT NULL,
	"booked_at" timestamp with time zone NOT NULL,
	"value_date" date,
	"provider_reference" text,
	"our_reference" text,
	"description" text,
	CONSTRAINT "external_statement_lines_provider_id_key" UNIQUE("source","provider_line_id"),
	CONSTRAINT "external_statement_lines_direction_check" CHECK ("external_statement_lines"."direction" in ('in', 'out')),
	CONSTRAINT "external_statement_lines_kind_check" CHECK ("external_statement_lines"."kind" in ('deposit', 'payout', 'return', 'broker_settlement', 'other')),
	CONSTRAINT "external_statement_lines_amount_check" CHECK ("external_statement_lines"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "external_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"asset" text NOT NULL,
	"provider_statement_id" text NOT NULL,
	"sequence" integer NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"opening_balance" numeric(38, 0) NOT NULL,
	"closing_balance" numeric(38, 0) NOT NULL,
	"content_hash" text NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "external_statements_provider_id_key" UNIQUE("source","asset","provider_statement_id"),
	CONSTRAINT "external_statements_sequence_key" UNIQUE("source","asset","sequence"),
	CONSTRAINT "external_statements_source_check" CHECK ("external_statements"."source" in ('bank')),
	CONSTRAINT "external_statements_period_check" CHECK ("external_statements"."period_end" > "external_statements"."period_start")
);
--> statement-breakpoint
CREATE TABLE "recon_breaks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"line_id" uuid,
	"journal_id" uuid,
	"customer_id" uuid,
	"transfer_id" uuid,
	"order_id" uuid,
	"bank_amount" numeric(38, 0),
	"ledger_amount" numeric(38, 0),
	"booked_at" timestamp with time zone NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"reason" text,
	"resolved_by" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "recon_breaks_line_id_unique" UNIQUE("line_id"),
	CONSTRAINT "recon_breaks_journal_id_unique" UNIQUE("journal_id"),
	CONSTRAINT "recon_breaks_type_check" CHECK ("recon_breaks"."type" in ('duplicate_at_bank', 'amount_differs', 'unknown_at_bank', 'not_in_ledger', 'not_at_bank')),
	CONSTRAINT "recon_breaks_state_check" CHECK ("recon_breaks"."state" in ('open', 'cleared', 'resolved')),
	CONSTRAINT "recon_breaks_reason_check" CHECK ("recon_breaks"."reason" is null or "recon_breaks"."reason" in ('OFFSET_AT_BANK', 'BANK_FEE_ACCEPTED', 'EXPLAINED_OUTSIDE')),
	CONSTRAINT "recon_breaks_sides_check" CHECK (num_nonnulls("recon_breaks"."line_id", "recon_breaks"."journal_id") >= 1 and ("recon_breaks"."line_id" is null) = ("recon_breaks"."bank_amount" is null) and ("recon_breaks"."journal_id" is null) = ("recon_breaks"."ledger_amount" is null)),
	CONSTRAINT "recon_breaks_resolved_check" CHECK (("recon_breaks"."state" = 'resolved') = ("recon_breaks"."reason" is not null) and ("recon_breaks"."state" = 'resolved') = ("recon_breaks"."resolved_by" is not null)),
	CONSTRAINT "recon_breaks_ended_check" CHECK (("recon_breaks"."state" = 'open') = ("recon_breaks"."ended_at" is null))
);
--> statement-breakpoint
CREATE TABLE "recon_matches" (
	"line_id" uuid PRIMARY KEY NOT NULL,
	"journal_id" uuid,
	"offset_line_id" uuid,
	"rule" text NOT NULL,
	"matched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recon_matches_journal_id_unique" UNIQUE("journal_id"),
	CONSTRAINT "recon_matches_offset_line_id_unique" UNIQUE("offset_line_id"),
	CONSTRAINT "recon_matches_rule_check" CHECK ("recon_matches"."rule" in ('bank_reference', 'our_reference', 'broker_fill', 'in_and_out', 'paired_by_person')),
	CONSTRAINT "recon_matches_one_other_side_check" CHECK (num_nonnulls("recon_matches"."journal_id", "recon_matches"."offset_line_id") = 1),
	CONSTRAINT "recon_matches_not_itself_check" CHECK ("recon_matches"."offset_line_id" is distinct from "recon_matches"."line_id")
);
--> statement-breakpoint
CREATE TABLE "recon_sources" (
	"source" text PRIMARY KEY NOT NULL,
	"watching_since" timestamp with time zone NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"last_sequence" integer,
	"last_error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "recon_sources_source_check" CHECK ("recon_sources"."source" in ('bank')),
	CONSTRAINT "recon_sources_last_error_check" CHECK ("recon_sources"."last_error" is null or "recon_sources"."last_error" ~ '^[A-Z][A-Z0-9_]{0,63}$')
);
--> statement-breakpoint
ALTER TABLE "mock_provider_records" DROP CONSTRAINT "mock_provider_records_kind_check";--> statement-breakpoint
ALTER TABLE "step_up_grants" DROP CONSTRAINT "step_up_grants_scope_check";--> statement-breakpoint
ALTER TABLE "external_statement_lines" ADD CONSTRAINT "external_statement_lines_statement_id_external_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."external_statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_statements" ADD CONSTRAINT "external_statements_asset_assets_code_fk" FOREIGN KEY ("asset") REFERENCES "public"."assets"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recon_breaks" ADD CONSTRAINT "recon_breaks_line_id_external_statement_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."external_statement_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recon_breaks" ADD CONSTRAINT "recon_breaks_journal_id_ledger_journals_id_fk" FOREIGN KEY ("journal_id") REFERENCES "public"."ledger_journals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recon_breaks" ADD CONSTRAINT "recon_breaks_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recon_breaks" ADD CONSTRAINT "recon_breaks_transfer_id_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recon_breaks" ADD CONSTRAINT "recon_breaks_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recon_matches" ADD CONSTRAINT "recon_matches_line_id_external_statement_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."external_statement_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recon_matches" ADD CONSTRAINT "recon_matches_journal_id_ledger_journals_id_fk" FOREIGN KEY ("journal_id") REFERENCES "public"."ledger_journals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recon_matches" ADD CONSTRAINT "recon_matches_offset_line_id_external_statement_lines_id_fk" FOREIGN KEY ("offset_line_id") REFERENCES "public"."external_statement_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "external_statement_lines_statement_idx" ON "external_statement_lines" USING btree ("statement_id","booked_at","id");--> statement-breakpoint
CREATE INDEX "external_statement_lines_reference_idx" ON "external_statement_lines" USING btree ("provider_reference");--> statement-breakpoint
CREATE INDEX "external_statement_lines_our_reference_idx" ON "external_statement_lines" USING btree ("our_reference");--> statement-breakpoint
CREATE INDEX "recon_breaks_state_idx" ON "recon_breaks" USING btree ("state","opened_at","id");--> statement-breakpoint
ALTER TABLE "mock_provider_records" ADD CONSTRAINT "mock_provider_records_kind_check" CHECK ("mock_provider_records"."kind" in ('kyc', 'kyb', 'screening', 'rails', 'custody', 'issuer', 'broker', 'marketData', 'statements'));--> statement-breakpoint
ALTER TABLE "step_up_grants" ADD CONSTRAINT "step_up_grants_scope_check" CHECK ("step_up_grants"."scope" in ('withdrawal:create', 'destination:add', 'api_key:create', 'api_key:rotate', 'security:change', 'ops:hold:release', 'ops:role:assign', 'ops:outbox:switch', 'ops:transfer:resolve', 'ops:order:resolve', 'ops:recon:resolve', 'ops:outbox:requeue', 'webhook:manage', 'passkey:add'));
--> statement-breakpoint
-- What the bank said and what it was matched with stay as they were.
-- forbid_update_delete() comes from the ledger_guards migration.
-- Written by hand: Drizzle does not model functions or triggers.
CREATE TRIGGER external_statements_append_only
  BEFORE UPDATE OR DELETE ON external_statements
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
--> statement-breakpoint
CREATE TRIGGER external_statement_lines_append_only
  BEFORE UPDATE OR DELETE ON external_statement_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
--> statement-breakpoint
CREATE TRIGGER recon_matches_append_only
  BEFORE UPDATE OR DELETE ON recon_matches
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
--> statement-breakpoint
SELECT attach_row_version('recon_breaks');
--> statement-breakpoint

-- A match is exact, whatever the application does. A line and a journal
-- moved the same cents of the same asset at the bank in the same
-- direction. Two lines that cancel out moved them in opposite ones.
CREATE FUNCTION recon_assert_exact_match() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.journal_id IS NOT NULL THEN
    PERFORM 1
       FROM external_statement_lines l
       JOIN external_statements s ON s.id = l.statement_id
       JOIN ledger_entries e ON e.journal_id = NEW.journal_id
       JOIN ledger_accounts a ON a.id = e.account_id
      WHERE l.id = NEW.line_id
        AND a.code = 'plat:bank'
        AND e.bucket = 'available'
        AND e.asset = s.asset
        AND e.amount = l.amount
        AND e.direction = CASE l.direction WHEN 'in' THEN 'debit' ELSE 'credit' END;
  ELSE
    PERFORM 1
       FROM external_statement_lines l
       JOIN external_statements s ON s.id = l.statement_id
       JOIN external_statement_lines o ON o.id = NEW.offset_line_id
       JOIN external_statements t ON t.id = o.statement_id
      WHERE l.id = NEW.line_id
        AND t.source = s.source
        AND t.asset = s.asset
        AND o.amount = l.amount
        AND o.direction <> l.direction;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'line % does not match exactly', NEW.line_id
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'recon_matches_exact';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER recon_matches_exact
  BEFORE INSERT ON recon_matches
  FOR EACH ROW EXECUTE FUNCTION recon_assert_exact_match();
