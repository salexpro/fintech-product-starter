import { describe, expect, it } from 'vitest'

import { lastMoveOf, type OpsCustomer } from './customers-query'
import { conversion, order, transfer } from './test-customer'

const freeze = { effect: 'stops', note: 'It stops.', inForce: true } as const
const frozen = {
  at: '2026-03-02T09:30:00.000Z',
  reason: null,
  reasonLabel: null,
  by: null,
}

const lastOf = (
  patch: Partial<OpsCustomer['underWay']>,
  since: OpsCustomer['frozen'] = null
) =>
  lastMoveOf({
    underWay: { transfers: [], orders: [], conversions: [], ...patch },
    frozen: since,
  })

describe('lastMoveOf', () => {
  it('is nothing while nothing is under way, or all of it waits for a person', () => {
    expect(lastOf({})).toBeNull()
    expect(
      lastOf({ transfers: null, orders: null, conversions: null })
    ).toBeNull()
    expect(
      lastOf(
        {
          transfers: (['held', 'parked'] as const).map((state) => ({
            transfer: transfer(1, { state }),
            freeze,
          })),
          orders: [{ order: order(2, { stuck: 'polling_ended' }), freeze }],
          conversions: [
            { conversion: conversion(3, { stuck: 'held_back' }), freeze },
          ],
        },
        frozen
      )
    ).toBeNull()
  })

  it('is the latest change of what goes on by itself, the freeze included', () => {
    const underWay = {
      transfers: [{ transfer: transfer(5), freeze }],
      orders: [
        { order: order(2, { updatedAt: '2026-03-02T09:20:00.000Z' }), freeze },
      ],
    }
    expect(lastOf({ transfers: underWay.transfers })).toBe(
      '2026-03-02T09:05:00.000Z'
    )
    expect(lastOf(underWay)).toBe('2026-03-02T09:20:00.000Z')
    expect(lastOf(underWay, frozen)).toBe(frozen.at)
  })
})
