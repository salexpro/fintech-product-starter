import { describe, expect, it } from 'vitest'

import { permissionsFor } from '../authz/permissions'
import { apiKeyGate, webhookDeliveryGate, webhookEndpointGate } from './gate'
import { MAX_ACTIVE_WEBHOOK_ENDPOINTS } from './webhooks'

const admin = permissionsFor(['ops_admin'])
const auditor = permissionsFor(['auditor'])
const otherTour = { record: 'a', caller: 'b' }

describe('apiKeyGate', () => {
  it('lets an admin rotate and revoke an active key', () => {
    expect(apiKeyGate({ state: 'active', permissions: admin })).toEqual({
      rotate: { allowed: true },
      revoke: { allowed: true },
    })
  })

  it.each(['expired', 'revoked'] as const)('closes both on %s', (state) => {
    const gate = apiKeyGate({ state, permissions: admin })
    expect(gate.rotate).toMatchObject({ reason: 'API_KEY_NOT_ACTIVE' })
    expect(gate.revoke).toMatchObject({ reason: 'API_KEY_NOT_ACTIVE' })
  })

  it('lets an auditor look and change nothing', () => {
    const gate = apiKeyGate({ state: 'active', permissions: auditor })
    expect(gate.rotate).toMatchObject({
      reason: 'INTEGRATIONS_MANAGE_NOT_PERMITTED',
    })
    expect(gate.revoke).toMatchObject({
      reason: 'INTEGRATIONS_MANAGE_NOT_PERMITTED',
    })
  })

  it('keeps one demo visitor off the key of another', () => {
    const gate = apiKeyGate({
      state: 'active',
      permissions: admin,
      journey: otherTour,
    })
    expect(gate.revoke).toMatchObject({ reason: 'DEMO_OTHER_TOUR' })
  })
})

describe('webhookEndpointGate', () => {
  const room = { activeEndpoints: 1 }

  it('pauses an active endpoint and resumes a paused one', () => {
    const active = webhookEndpointGate({
      ...room,
      status: 'active',
      permissions: admin,
    })
    expect(active.pause).toEqual({ allowed: true })
    expect(active.resume).toMatchObject({ reason: 'WEBHOOK_ENDPOINT_ACTIVE' })
    const paused = webhookEndpointGate({
      ...room,
      status: 'paused',
      permissions: admin,
    })
    expect(paused.resume).toEqual({ allowed: true })
    expect(paused.pause).toMatchObject({ reason: 'WEBHOOK_ENDPOINT_PAUSED' })
    // A leaked secret has to be replaceable whether or not it is in use
    expect(active.rotateSecret).toEqual({ allowed: true })
    expect(paused.rotateSecret).toEqual({ allowed: true })
  })

  it('lets an auditor look and change nothing', () => {
    const gate = webhookEndpointGate({
      ...room,
      status: 'active',
      permissions: auditor,
    })
    expect(gate.pause.allowed).toBe(false)
    expect(gate.rotateSecret.allowed).toBe(false)
  })

  it('resumes none while as many are active as can be, and says so', () => {
    const full = webhookEndpointGate({
      activeEndpoints: MAX_ACTIVE_WEBHOOK_ENDPOINTS,
      status: 'paused',
      permissions: admin,
    })
    expect(full.resume).toEqual({
      allowed: false,
      reason: 'WEBHOOK_ENDPOINT_LIMIT',
      message: `${MAX_ACTIVE_WEBHOOK_ENDPOINTS} endpoints are active, the most there can be. Pause one first.`,
    })
    // The rest is not held up by it
    expect(full.rotateSecret).toEqual({ allowed: true })
    expect(
      webhookEndpointGate({
        activeEndpoints: MAX_ACTIVE_WEBHOOK_ENDPOINTS - 1,
        status: 'paused',
        permissions: admin,
      }).resume
    ).toEqual({ allowed: true })
  })
})

describe('webhookDeliveryGate', () => {
  const input = { endpointStatus: 'active', permissions: admin } as const

  it('sends a finished delivery again, delivered or not', () => {
    for (const state of ['delivered', 'failed'] as const) {
      expect(webhookDeliveryGate({ ...input, state }).sendAgain).toEqual({
        allowed: true,
      })
    }
  })

  it('leaves one alone that is waiting anyway', () => {
    expect(
      webhookDeliveryGate({ ...input, state: 'waiting' }).sendAgain
    ).toMatchObject({ reason: 'WEBHOOK_DELIVERY_WAITING' })
  })

  it('sends nothing to a paused endpoint', () => {
    expect(
      webhookDeliveryGate({
        ...input,
        endpointStatus: 'paused',
        state: 'failed',
      }).sendAgain
    ).toMatchObject({ reason: 'WEBHOOK_ENDPOINT_PAUSED' })
  })

  it('asks the permission and the tour', () => {
    expect(
      webhookDeliveryGate({ ...input, permissions: auditor, state: 'failed' })
        .sendAgain
    ).toMatchObject({ reason: 'INTEGRATIONS_MANAGE_NOT_PERMITTED' })
    expect(
      webhookDeliveryGate({ ...input, journey: otherTour, state: 'failed' })
        .sendAgain
    ).toMatchObject({ reason: 'DEMO_OTHER_TOUR' })
  })
})
