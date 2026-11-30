-- A customer record goes with the customer role. Roles given before this
-- table existed get theirs here, with the ledger account that belongs to
-- it, so the rule holds from this migration on. New grants are handled
-- by setRoles in src/server/authz/roles.ts. Safe to run on an empty
-- database: it then finds nothing to do.
INSERT INTO customers (user_id)
SELECT r.user_id
  FROM user_roles r
 WHERE r.role = 'customer'
ON CONFLICT (user_id) DO NOTHING;
--> statement-breakpoint
-- The same row openCustomerAccount writes: credit normal, never negative.
INSERT INTO ledger_accounts (code, kind, normal_side, allow_negative, name)
SELECT 'cust:' || c.id::text, 'customer', 'credit', false, 'Customer'
  FROM customers c
ON CONFLICT (code) DO NOTHING;
