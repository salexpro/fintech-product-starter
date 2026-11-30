import 'server-only'

/**
 * The idempotency key for one step a flow asks a provider to take, such
 * as paying out a transfer or minting for a conversion.
 *
 * The key names the record and the step, and never the event that
 * happened to run it. A step can run under more than one event: the
 * outbox retries an event, a sweeper or a person requeues one, and a
 * parked record resumes under a fresh event. Each of those must reach
 * the same outside record. A key taken from the event id would change
 * with the event, and the provider would act twice: a second payout, a
 * second order, a second mint.
 *
 * So every call names its step and the ids that make it unique:
 *
 *     providerKey('payout', transferId)          payout:<transferId>
 *     providerKey('deposit', transferId)         deposit:<transferId>
 *     providerKey('order-submit', orderId)       order-submit:<orderId>
 *     providerKey('order-cancel', orderId)       order-cancel:<orderId>
 *     providerKey('mint', conversionId)          mint:<conversionId>
 *     providerKey('burn', conversionId)          burn:<conversionId>
 *     providerKey('kyc-session', applicationId, String(submission))
 *
 * A step that may rightly happen again for the same record, such as a
 * new identity check after the person sends their answers again, adds
 * what tells the two apart (the submission number) as one more id.
 */
export function providerKey(step: string, ...ids: string[]): string {
  if (!/^[a-z][a-z0-9-]*$/.test(step)) {
    throw new RangeError(
      `A provider key step is lowercase words joined by dashes, not "${step}"`
    )
  }
  if (ids.length === 0) {
    throw new RangeError(`The provider key for ${step} names no record`)
  }
  for (const id of ids) {
    // A colon in an id would let two records share a key:
    // a:b + c and a + b:c
    if (id === '' || id.includes(':')) {
      throw new RangeError(
        `A provider key id is not empty and has no colon, for ${step}`
      )
    }
  }
  return [step, ...ids].join(':')
}
