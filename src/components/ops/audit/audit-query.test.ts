import { describe, expect, it } from 'vitest'

import { AUDIT_ACTIONS } from '~domain/audit/types'

import { actionWords } from './audit-query'

describe('actionWords', () => {
  it('names what was done once, as a trail line reads it', () => {
    expect(actionWords('transfers.transfer.created')).toBe('Transfer created')
    expect(`${actionWords('compliance.hold.released')} by Riley Chen`).toBe(
      'Hold released by Riley Chen'
    )
  })

  it.each(AUDIT_ACTIONS)('puts %s in plain words', (action) => {
    const words = actionWords(action)
    // A capital first, no full stop, and nothing of the code's spelling
    expect(words).toMatch(/^[A-Z][a-z]/)
    expect(words).not.toMatch(/[._]|\.$/)
    // No word said twice in a row, such as "Transfers transfer"
    expect(words).not.toMatch(/\b(\w+?)s? \1s?\b/i)
    // The area the action is filed under is not repeated before it
    const [area, thing] = action.split('.')
    if (area !== thing && area.startsWith(thing)) {
      expect(words.toLowerCase()).not.toMatch(new RegExp(`\\b${area}\\b`))
    }
  })

  it('gives every action words of its own', () => {
    const all = AUDIT_ACTIONS.map(actionWords)
    expect(new Set(all).size).toBe(AUDIT_ACTIONS.length)
  })

  it('reads every action as a short sentence with who did it', () => {
    expect(
      Object.fromEntries(AUDIT_ACTIONS.map((a) => [a, actionWords(a)]))
    ).toEqual({
      'auth.account.recovered': 'Got back into an account',
      'auth.authenticator.added': 'Authenticator app set up',
      'auth.backup_codes.made': 'New backup codes',
      'auth.passkey.added': 'Passkey added',
      'auth.passkey.removed': 'Passkey removed',
      'auth.passkey.renamed': 'Passkey renamed',
      'auth.password_link.sent': 'Link to a new password sent',
      'auth.recovery.failed': 'Wrong code, not signed in',
      'auth.sessions.revoked': 'Sessions signed out',
      'auth.step_up.bypassed': 'Request without step-up',
      'auth.step_up.failed': 'Step-up failed',
      'auth.step_up.verified': 'Step-up passed',
      'authz.roles.changed': 'Roles changed',
      'alerts.alert.taken': 'Alert taken',
      'approvals.request.approved': 'Request approved',
      'approvals.request.declined': 'Request declined',
      'approvals.request.filed': 'Second person asked for',
      'approvals.request.lapsed': 'Request lapsed',
      'approvals.request.withdrawn': 'Request withdrawn',
      'business.application.decided': 'Business application decided',
      'business.application.decision_refused':
        'Refused decision on own business application',
      'business.application.saved': 'Business application saved',
      'business.application.started': 'Business application started',
      'business.application.submitted': 'Business application submitted',
      'compliance.hold.opened': 'Hold opened',
      'compliance.hold.rejected': 'Hold rejected',
      'compliance.hold.released': 'Hold released',
      'conversions.conversion.confirmed': 'Conversion confirmed',
      'conversions.conversion.ended_by_lost_run':
        'Conversion ended as an earlier run decided',
      'conversions.conversion.failed': 'Conversion failed',
      'conversions.conversion.polling_restarted':
        'Checks with the issuer restarted',
      'conversions.conversion.requested': 'Conversion requested',
      'conversions.conversion.submitted': 'Conversion sent to the issuer',
      'customers.customer.kind_changed': 'Customer changed to a business',
      'customers.customer.level_changed': 'Limits of a customer changed',
      'customers.customer.status_changed': 'Customer status changed',
      'customers.customer.verified': 'Customer verified',
      'customers.customer.viewed': 'Customer page opened',
      'integrations.api_key.created': 'Partner API key made',
      'integrations.api_key.revoked': 'Partner API key revoked',
      'integrations.api_key.rotated': 'Partner API key rotated',
      'integrations.webhook_delivery.sent_again': 'Webhook sent again',
      'integrations.webhook_endpoint.created': 'Webhook endpoint added',
      'integrations.webhook_endpoint.paused': 'Webhook endpoint paused',
      'integrations.webhook_endpoint.resumed': 'Webhook endpoint resumed',
      'integrations.webhook_endpoint.secret_rotated':
        'Webhook signing secret rotated',
      'ledger.account.opened': 'Ledger account opened',
      'ledger.journal.posted': 'Journal posted',
      'ledger.journal.reverted': 'Journal reverted',
      'onboarding.application.decided': 'Identity application decided',
      'onboarding.application.decision_refused':
        'Refused decision on own application',
      'onboarding.application.saved': 'Identity application saved',
      'onboarding.application.started': 'Identity application started',
      'onboarding.application.submitted': 'Identity application submitted',
      'onboarding.sandbox.outcome_chosen': 'Mock identity check result chosen',
      'orders.order.broker_cancel_sent': 'Cancellation sent to the broker',
      'orders.order.cancel_requested': 'Order cancellation requested',
      'orders.order.cancelled': 'Order cancelled',
      'orders.order.expired': 'Order expired',
      'orders.order.filled': 'Order filled',
      'orders.order.partially_filled': 'Order partly filled',
      'orders.order.placed': 'Order placed',
      'orders.order.rejected': 'Order rejected',
      'orders.order.submitted': 'Order sent to the broker',
      'outbox.event.dead': 'Outbox event marked dead',
      'outbox.event.requeued': 'Outbox event requeued',
      'reconciliation.break.cleared': 'Reconciliation break cleared',
      'reconciliation.break.identified': 'Reconciliation break identified',
      'reconciliation.break.opened': 'Reconciliation break opened',
      'reconciliation.break.resolved': 'Reconciliation break ended',
      'reconciliation.statement.refused': 'Bank statement refused',
      'system.switch.changed': 'System switch changed',
      'transfers.destination.added': 'Withdrawal address added',
      'transfers.destination.removed': 'Withdrawal address removed',
      'transfers.transfer.created': 'Transfer created',
      'transfers.transfer.ended_by_lost_run':
        'Transfer ended as an earlier run decided',
      'transfers.transfer.parked': 'Transfer parked',
      'transfers.transfer.status_unreadable':
        'Transfer status could not be read',
      'transfers.transfer.unparked': 'Transfer unparked',
      'transfers.travel_rule.approved': 'Travel Rule record approved',
      'transfers.travel_rule.asked_again': 'Travel Rule record tried again',
      'transfers.travel_rule.rejected': 'Travel Rule record rejected',
      'transfers.travel_rule.review_opened': 'Travel Rule review opened',
    })
  })

  it('still reads an action the code no longer knows, from an older row', () => {
    // The database takes any text as an action
    expect(actionWords('payouts.payout.sent_twice')).toBe('Payout sent twice')
    expect(actionWords('cards.limit.raised')).toBe('Cards limit raised')
    expect(actionWords('backfill')).toBe('Backfill')
  })
})
