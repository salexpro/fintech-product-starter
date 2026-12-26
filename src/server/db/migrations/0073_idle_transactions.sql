-- Written by hand: Drizzle does not model the settings of a database.
--
-- A transaction that stands still keeps its locks, and whatever needs one of
-- them stands still with it, such as every payment of a customer. When part of
-- what it waits for is outside the database, Postgres sees no deadlock. So
-- after a minute it ends a transaction that does nothing. The longest call the
-- app makes inside of one is over in ten seconds (PROVIDER_DEADLINE_MS).
--
-- It holds for every new connection to this database, through a pooler too.
-- Only the owner of the database can set it. Where that is another role than
-- the one that migrates, docs/deploy.md says what to run.
DO $$
BEGIN
  EXECUTE format(
    'ALTER DATABASE %I SET idle_in_transaction_session_timeout = %L',
    current_database(), '1min'
  );
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'idle_in_transaction_session_timeout is left as it is: only the owner of the database can set it';
END;
$$;
