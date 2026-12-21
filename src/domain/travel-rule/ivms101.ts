import type { CustomerKind } from '../customers/customer'

/**
 * The Travel Rule message, in the shape of the interVASP data model
 * IVMS101.2023 (https://intervasp.org/). The names of the fields are the
 * standard's. Only the fields the app can fill are here:
 *
 * - The whole name goes in `primaryIdentifier`. The standard allows that
 *   when the sender cannot split a name in two.
 * - A person's name is typed `LEGL`, a legal name, though it is the one
 *   they signed up with or the customer gave, and nobody checked it.
 *   `MISC` would say so, but the standard wants at least one `LEGL` for
 *   each person (its constraint C6).
 * - The originator's address, document number and date of birth are not
 *   collected, so the message has none. The standard accepts a customer
 *   number alone (its constraint C1). Regulation (EU) 2023/1113 does not:
 *   Article 14(1)(d) asks for more. See docs/flows/travel-rule.md.
 */
export interface NaturalPersonIvms {
  naturalPerson: {
    name: {
      nameIdentifier: {
        primaryIdentifier: string
        naturalPersonNameIdentifierType: 'LEGL'
      }[]
    }
    customerIdentification?: string
  }
  accountNumber: string[]
}

export interface LegalPersonIvms {
  legalPerson: {
    name: {
      nameIdentifier: {
        legalPersonName: string
        legalPersonNameIdentifierType: 'LEGL'
      }[]
    }
    customerIdentification?: string
  }
  accountNumber: string[]
}

export type PersonIvms = NaturalPersonIvms | LegalPersonIvms

export interface Ivms101 {
  payloadMetadata: { payloadVersion: '101.2023' }
  originator: { originatorPerson: PersonIvms[] }
  beneficiary: { beneficiaryPerson: PersonIvms[] }
}

interface Party {
  kind: CustomerKind
  name: string
  account: string
  customerNumber?: string
}

function personOf(party: Party): PersonIvms {
  const accountNumber = [party.account]
  const number = party.customerNumber
    ? { customerIdentification: party.customerNumber }
    : {}
  return party.kind === 'business'
    ? {
        legalPerson: {
          name: {
            nameIdentifier: [
              {
                legalPersonName: party.name,
                legalPersonNameIdentifierType: 'LEGL',
              },
            ],
          },
          ...number,
        },
        accountNumber,
      }
    : {
        naturalPerson: {
          name: {
            nameIdentifier: [
              {
                primaryIdentifier: party.name,
                naturalPersonNameIdentifierType: 'LEGL',
              },
            ],
          },
          ...number,
        },
        accountNumber,
      }
}

/** The message about one send. */
export function toIvms101(input: {
  originator: { kind: CustomerKind; name: string; customerId: string }
  /**
   * Who receives. A customer who sends to themselves is of their own
   * kind. Anyone else is a person: the form asks for one.
   */
  recipient: { kind: CustomerKind; name: string; address: string }
}): Ivms101 {
  const { originator, recipient } = input
  return {
    payloadMetadata: { payloadVersion: '101.2023' },
    originator: {
      originatorPerson: [
        personOf({
          kind: originator.kind,
          name: originator.name,
          account: originator.customerId,
          customerNumber: originator.customerId,
        }),
      ],
    },
    beneficiary: {
      beneficiaryPerson: [
        personOf({
          kind: recipient.kind,
          name: recipient.name,
          account: recipient.address,
        }),
      ],
    },
  }
}
