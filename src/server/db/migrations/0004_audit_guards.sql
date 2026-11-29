-- The audit log is append-only. forbid_update_delete() comes from the
-- ledger_guards migration.
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
