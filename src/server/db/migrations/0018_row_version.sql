-- The version of a row that people act on: rowVersion() in
-- src/server/db/schema/columns.ts. Written by hand: Drizzle does not
-- model functions or triggers.
--
-- The database adds one to the version on every update of the row,
-- whatever the statement says. An update that sets the version itself,
-- that writes back a spread of a row read earlier, an upsert and an
-- UPDATE ... FROM all leave it one higher than it was, never the same
-- and never two higher. The column must be called version.
CREATE FUNCTION bump_row_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- Puts that trigger on a table. Call it in the custom migration that
-- goes with the table, after the table exists:
--
--   SELECT attach_row_version('holds');
--
-- It makes the trigger holds_row_version, BEFORE UPDATE FOR EACH ROW,
-- and refuses a table that has no version column of type integer that
-- is never null. Calling it again for the same table changes nothing.
CREATE FUNCTION attach_row_version(target regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_attribute a
     WHERE a.attrelid = target
       AND a.attname = 'version'
       AND NOT a.attisdropped
       AND a.atttypid = 'integer'::regtype
       AND a.attnotnull
  ) THEN
    RAISE EXCEPTION '% has no version column that is an integer and not null', target
      USING ERRCODE = 'undefined_column';
  END IF;

  EXECUTE format(
    'CREATE OR REPLACE TRIGGER %I BEFORE UPDATE ON %s '
      'FOR EACH ROW EXECUTE FUNCTION bump_row_version()',
    (SELECT c.relname FROM pg_class c WHERE c.oid = target) || '_row_version',
    target
  );
END;
$$;
