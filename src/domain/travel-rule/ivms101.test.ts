import { describe, expect, it } from 'vitest'

import { toIvms101 } from './ivms101'

const address = '0x5eed000000000000000000000000000000000001'

describe('toIvms101', () => {
  it('writes a person who sends to another person, with nothing it does not know', () => {
    const message = toIvms101({
      originator: { kind: 'person', name: 'Jordan Lee', customerId: 'c1' },
      recipient: { kind: 'person', name: 'Nadia Ferro', address },
    })
    // The whole object: a field with no value is absent, not null
    expect(JSON.parse(JSON.stringify(message))).toStrictEqual({
      payloadMetadata: { payloadVersion: '101.2023' },
      originator: {
        originatorPerson: [
          {
            naturalPerson: {
              name: {
                nameIdentifier: [
                  {
                    primaryIdentifier: 'Jordan Lee',
                    naturalPersonNameIdentifierType: 'LEGL',
                  },
                ],
              },
              customerIdentification: 'c1',
            },
            accountNumber: ['c1'],
          },
        ],
      },
      beneficiary: {
        beneficiaryPerson: [
          {
            naturalPerson: {
              name: {
                nameIdentifier: [
                  {
                    primaryIdentifier: 'Nadia Ferro',
                    naturalPersonNameIdentifierType: 'LEGL',
                  },
                ],
              },
            },
            accountNumber: [address],
          },
        ],
      },
    })
  })

  it('writes a business as a legal person, on both sides when it sends to itself', () => {
    const { originator, beneficiary } = toIvms101({
      originator: {
        kind: 'business',
        name: 'Example Bakery',
        customerId: 'c2',
      },
      recipient: { kind: 'business', name: 'Example Bakery', address },
    })
    const name = {
      nameIdentifier: [
        {
          legalPersonName: 'Example Bakery',
          legalPersonNameIdentifierType: 'LEGL',
        },
      ],
    }
    expect(originator.originatorPerson).toStrictEqual([
      {
        legalPerson: { name, customerIdentification: 'c2' },
        accountNumber: ['c2'],
      },
    ])
    expect(beneficiary.beneficiaryPerson).toStrictEqual([
      { legalPerson: { name }, accountNumber: [address] },
    ])
  })
})
