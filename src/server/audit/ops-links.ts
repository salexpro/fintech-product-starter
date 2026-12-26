import 'server-only'

/**
 * The page of the ops console that shows a record, by the kind of
 * record an outbox event or an audit row names. Each area's detail page
 * lives at `/ops/<area>/<id>`. A kind with no page, such as a user, gets
 * no link.
 */
const OPS_PAGES: Readonly<Record<string, string>> = {
  customer: '/ops/customers',
  transfer: '/ops/transfers',
  order: '/ops/orders',
  conversion: '/ops/conversions',
  screening_hold: '/ops/holds',
  kyc_application: '/ops/kyc',
  kyb_application: '/ops/kyb',
  outbox_event: '/ops/outbox',
  ledger_journal: '/ops/ledger',
  recon_break: '/ops/reconciliation/breaks',
  api_key: '/ops/integrations/keys',
  webhook_endpoint: '/ops/integrations/webhooks',
  webhook_delivery: '/ops/integrations/deliveries',
  // An announcement is named by the transfer it tells about
  announcement: '/ops/transfers',
}

/** Every record with a page has a UUID for its id. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The path of the record's ops page, or null when it has none. */
export function opsPathOf(type: string, id: string): string | null {
  const base = Object.hasOwn(OPS_PAGES, type) ? OPS_PAGES[type] : undefined
  return base && UUID.test(id) ? `${base}/${id.toLowerCase()}` : null
}

/** A record as a row links to it. */
export function recordRef(type: string, id: string) {
  return { type, id, opsPath: opsPathOf(type, id) }
}
