CREATE TABLE "ledger_differences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"kind" text NOT NULL,
	"reference" text NOT NULL,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "ledger_differences_type_check" CHECK ("ledger_differences"."type" in ('orphaned_lock', 'only_in_tigerbeetle', 'only_in_postgres', 'different_entries')),
	CONSTRAINT "ledger_differences_claimed_check" CHECK ("ledger_differences"."claimed_at" is null or "ledger_differences"."type" = 'orphaned_lock')
);
--> statement-breakpoint
CREATE TABLE "ledger_store" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"store" text NOT NULL,
	"namespace" uuid DEFAULT gen_random_uuid() NOT NULL,
	"database" text,
	"chosen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_store_singleton_check" CHECK ("ledger_store"."singleton"),
	CONSTRAINT "ledger_store_store_check" CHECK ("ledger_store"."store" in ('postgres', 'tigerbeetle'))
);
--> statement-breakpoint
CREATE TABLE "ledger_sweep" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"transfers_to" bigint DEFAULT 0 NOT NULL,
	"compared_at" timestamp with time zone,
	"postgres" text,
	CONSTRAINT "ledger_sweep_singleton_check" CHECK ("ledger_sweep"."singleton")
);
--> statement-breakpoint
CREATE TABLE "ledger_turns" (
	"record" text PRIMARY KEY NOT NULL,
	"turn" integer NOT NULL,
	"checked" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_differences_open_key" ON "ledger_differences" USING btree ("kind","reference","type") WHERE "ledger_differences"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "ledger_turns_unchecked_idx" ON "ledger_turns" USING btree ("record") WHERE "ledger_turns"."turn" > "ledger_turns"."checked";
--> statement-breakpoint
-- Written by hand: Drizzle does not model functions or triggers.
-- The choice is made once. Every id in TigerBeetle is made from the
-- namespace, so another one would post everything a second time. Only
-- "database" can change, by hand, for a database that was moved.
CREATE TRIGGER ledger_store_written_once
  BEFORE UPDATE OF singleton, store, namespace OR DELETE ON ledger_store
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
--> statement-breakpoint

-- With TigerBeetle, Postgres holds no balance. An app that starts with the
-- wrong setting stops, and this refuses its posts until it does. So it does
-- for a script, and for a version of the app that knows no other store.
CREATE FUNCTION ledger_assert_balances_kept_here() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM ledger_store WHERE store = 'tigerbeetle') THEN
    RAISE EXCEPTION 'this ledger keeps its balances in TigerBeetle'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_balances_kept_here
  BEFORE INSERT ON ledger_balances
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_assert_balances_kept_here();
