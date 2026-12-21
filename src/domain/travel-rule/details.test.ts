import { describe, expect, it } from 'vitest'

import {
  checkAddressDetails,
  describeHolder,
  type AddressDetails,
} from './details'

const own: AddressDetails = {
  heldBy: 'self_hosted',
  providerId: null,
  recipient: 'self',
  recipientName: null,
}
const check = (patch: Partial<AddressDetails>) =>
  checkAddressDetails({ ...own, ...patch }, ['harbor'])

describe('checkAddressDetails', () => {
  it('takes an own wallet, a listed provider and one that is not listed', () => {
    expect(check({})).toEqual({ ok: true, details: own })
    expect(check({ heldBy: 'provider', providerId: 'harbor' }).ok).toBe(true)
    expect(check({ heldBy: 'provider' }).ok).toBe(true)
  })

  it('keeps the name of another person in its clean form', () => {
    expect(
      check({ recipient: 'other', recipientName: ' Nadia  Ferro ' })
    ).toMatchObject({ ok: true, details: { recipientName: 'Nadia Ferro' } })
  })

  it.each([
    [{ providerId: 'harbor' }, 'providerId'],
    [{ heldBy: 'provider', providerId: 'nobody' }, 'providerId'],
    [{ recipientName: 'Nadia Ferro' }, 'recipientName'],
    [{ recipient: 'other' }, 'recipientName'],
    [{ recipient: 'other', recipientName: 'xxxx' }, 'recipientName'],
  ] as const)('refuses %j, under %s', (patch, field) => {
    expect(check(patch)).toMatchObject({ ok: false, field })
  })
})

describe('describeHolder', () => {
  it('names the provider and the person when it knows them', () => {
    const at = { heldBy: 'provider', providerName: 'Harbor' } as const
    const none = { recipient: 'self', recipientName: null } as const
    const nadia = { recipient: 'other', recipientName: 'Nadia Ferro' } as const
    expect(describeHolder({ ...at, ...none })).toBe('Your account at Harbor')
    expect(describeHolder({ ...at, providerName: null, ...nadia })).toBe(
      'The account of Nadia Ferro at another provider'
    )
    const keys = { heldBy: 'self_hosted', providerName: null } as const
    expect(describeHolder({ ...keys, ...none })).toBe('Your own wallet')
    expect(describeHolder({ ...keys, ...nadia })).toBe(
      'A wallet of Nadia Ferro'
    )
  })
})
