import { describe, expect, it } from 'vitest'

import type { ApiConversion } from '~components/convert/types'
import { filled, order } from '~components/trade/test-orders'
import { transfer } from '~components/transfers/test-helpers'

import { latestActivity, standingOf, type Activity } from './latest'

const at = (minute: number) =>
  `2026-03-01T10:${String(minute).padStart(2, '0')}:00.000Z`

const conversion = (patch: Partial<ApiConversion> = {}) =>
  ({
    id: 'c',
    displayState: 'confirmed',
    createdAt: at(0),
    ...patch,
  }) as ApiConversion

describe('the latest of transfers, orders and conversions', () => {
  it('are one list, newest first, and no longer than asked for', () => {
    const latest = latestActivity(
      {
        transfers: [
          transfer({ id: 't5', createdAt: at(5) }),
          transfer({ id: 't1', createdAt: at(1) }),
        ],
        orders: [
          order({ id: 'o4', createdAt: at(4) }),
          order({ id: 'o2', createdAt: at(2) }),
        ],
        conversions: [conversion({ id: 'c3', createdAt: at(3) })],
      },
      4
    )
    expect(latest.map(({ kind, id }) => [kind, id])).toEqual([
      ['transfer', 't5'],
      ['order', 'o4'],
      ['conversion', 'c3'],
      ['order', 'o2'],
    ])
  })

  it('stand in one order also where two happened in the same moment', () => {
    const lists = {
      transfers: [transfer({ id: 'a', createdAt: at(1) })],
      orders: [order({ id: 'b', createdAt: at(1) })],
      conversions: [],
    }
    expect(latestActivity(lists, 5).map(({ id }) => id)).toEqual(['b', 'a'])
  })
})

describe('where a movement stands', () => {
  const of = {
    transfer: (state: 'completed' | 'returned'): Activity => ({
      kind: 'transfer',
      id: 't',
      at: at(1),
      transfer: transfer({ state }),
    }),
    order: (shown = order()): Activity => ({
      kind: 'order',
      id: 'o',
      at: at(1),
      order: shown,
    }),
    conversion: (displayState: ApiConversion['displayState']): Activity => ({
      kind: 'conversion',
      id: 'c',
      at: at(1),
      conversion: conversion({ displayState }),
    }),
  }

  it('is not said of one that is simply done', () => {
    expect(standingOf(of.transfer('completed'))).toBeNull()
    expect(standingOf(of.order(filled()))).toBeNull()
    expect(standingOf(of.conversion('confirmed'))).toBeNull()
  })

  it('is said in the words of its flow otherwise', () => {
    expect(standingOf(of.transfer('returned'))?.label).toBe('Returned')
    expect(standingOf(of.order())?.label).toBe('Open')
    expect(standingOf(of.conversion('failed'))?.label).toBe('Failed')
  })
})
