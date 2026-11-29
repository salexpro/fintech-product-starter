-- Guards for the ledger that hold whatever the application does.
-- Written by hand: Drizzle does not model functions or triggers.

-- Append-only tables. Shared by every table that must never be edited.
CREATE FUNCTION forbid_update_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_journals_append_only
  BEFORE UPDATE OR DELETE ON ledger_journals
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
--> statement-breakpoint

-- Every journal balances: for each asset, debits equal credits. The
-- check is deferred to commit so the entries of one journal can be
-- inserted one statement at a time.
CREATE FUNCTION ledger_assert_journal_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  off record;
BEGIN
  SELECT e.asset,
         sum(CASE e.direction WHEN 'debit' THEN e.amount ELSE -e.amount END) AS net
    INTO off
    FROM ledger_entries e
   WHERE e.journal_id = NEW.journal_id
   GROUP BY e.asset
  HAVING sum(CASE e.direction WHEN 'debit' THEN e.amount ELSE -e.amount END) <> 0
   LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'journal % does not balance for %: debits minus credits is %',
      NEW.journal_id, off.asset, off.net
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'ledger_entries_balanced';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_journal_balanced();
--> statement-breakpoint

-- A journal has at least two entries by the time it commits.
CREATE FUNCTION ledger_assert_journal_has_entries() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM ledger_entries e WHERE e.journal_id = NEW.id) < 2 THEN
    RAISE EXCEPTION 'journal % has fewer than two entries', NEW.id
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'ledger_journals_has_entries';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_journals_has_entries
  AFTER INSERT ON ledger_journals
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_journal_has_entries();
