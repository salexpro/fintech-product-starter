/**
 * What each type of event is about, for staff who read them in the console.
 * A type that has happened ("Transfer created") says what happened; one that
 * is due says what the app does next.
 */
const EVENT_TYPE_WORDS: Readonly<Record<string, string>> = {
  'transfer.created': 'Transfer created',
  'transfer.cleared': 'Cleared to go out',
  'transfer.screening.decided': 'Hold decided',
  'transfer.travel_rule_due': 'Travel Rule step due',
  'transfer.status_due': 'Status check due',
  'order.created': 'Order placed',
  'order.poll': 'Check with the broker due',
  'order.cancel_requested': 'Cancellation asked for',
  'order.time_ended': 'Time of the order ended',
  'order.account_paused': 'Order of a frozen account to end',
  'conversion.created': 'Conversion requested',
  'conversion.poll': 'Check with the issuer due',
  'kyc_application.submitted': 'Identity application sent',
  'kyc_application.check_due': 'Identity check result due',
  'kyb_application.submitted': 'Business application sent',
  'kyb_application.check_due': 'Business check result due',
  'recovery.password_asked': 'Link to a new password asked for',
  'recovery.recorded': 'Mail about a recovery due',
  'recovery.codes_made': 'Mail about new backup codes due',
  'integrations.announce': 'Transfer to announce',
  'integrations.deliver': 'Webhook to send',
  'example.noop': 'Example event',
}

/** An event type in words. One this file does not know reads as its parts. */
export function eventTypeWords(type: string): string {
  if (Object.hasOwn(EVENT_TYPE_WORDS, type)) return EVENT_TYPE_WORDS[type]
  const words = type.replace(/[._]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** Whether a type has words of its own here. */
export const hasEventTypeWords = (type: string): boolean =>
  Object.hasOwn(EVENT_TYPE_WORDS, type)
