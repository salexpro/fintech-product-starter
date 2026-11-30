-- A customer's status moves through a state machine, and the
-- transitions log has one row for every move, the first one when the
-- customer is opened (openCustomer and setCustomerStatus in
-- src/server/customers). Customers made before that rule, by the
-- 0016_customers_backfill migration or by the code of that time, have
-- no rows. They get them here, so their timeline starts where it should
-- and ends at the status they have. Running it again changes nothing.
--
-- First, the move every customer starts with: from no state to active,
-- made by the system, dated when the customer was made.
INSERT INTO state_transitions
  (aggregate_type, aggregate_id, from_state, to_state, detail, actor_type, created_at)
SELECT 'customer', c.id::text, NULL, 'active', '{"backfilled": true}'::jsonb,
       'system', c.created_at
  FROM customers c
 WHERE NOT EXISTS (
         SELECT 1
           FROM state_transitions s
          WHERE s.aggregate_type = 'customer'
            AND s.aggregate_id = c.id::text
       )
 ORDER BY c.created_at, c.id;
--> statement-breakpoint

-- Then, for a customer whose status changed before its moves were
-- logged, one more move: from the last state in the log to the status
-- it has now, dated at its last change. The steps in between are not
-- known, and the audit log keeps them.
INSERT INTO state_transitions
  (aggregate_type, aggregate_id, from_state, to_state, detail, actor_type, created_at)
SELECT 'customer', c.id::text, last.to_state, c.status,
       '{"backfilled": true}'::jsonb, 'system', c.updated_at
  FROM customers c
 CROSS JOIN LATERAL (
         SELECT s.to_state
           FROM state_transitions s
          WHERE s.aggregate_type = 'customer'
            AND s.aggregate_id = c.id::text
          ORDER BY s.id DESC
          LIMIT 1
       ) last
 WHERE last.to_state <> c.status
 ORDER BY c.updated_at, c.id;
