import { describe, expect, it } from 'vitest'

import {
  checkAddress,
  checkLabel,
  checksumAddress,
  DEFAULT_COOL_OFF_HOURS,
  describeDestination,
  destinationUseAt,
  shortAddress,
  usableAfter,
} from './destinations'
import { checkTransferAmount } from './limits'

const address = `0x${'ab12'.repeat(10)}`

describe('an address', () => {
  it('is 0x and 40 hexadecimal characters, kept in lower case', () => {
    expect(checkAddress(`  0x${'AB12'.repeat(10)} `)).toEqual({
      ok: true,
      address,
    })
  })

  it('refuses anything else, with one sentence that says the format', () => {
    for (const text of [
      '',
      address.slice(0, -1),
      `${address}0`,
      address.replace('0x', ''),
      `0x${'g'.repeat(40)}`,
      'my wallet',
    ]) {
      expect(checkAddress(text)).toEqual({
        ok: false,
        message:
          'An address is 0x followed by 40 characters from 0 to 9 and a to f.',
      })
    }
  })

  it('refuses the address of all zeros, which nobody holds', () => {
    expect(checkAddress(`0x${'0'.repeat(40)}`)).toMatchObject({ ok: false })
  })

  it('is shown short in a list, with its start and its end', () => {
    expect(shortAddress(address)).toBe('0xab12...ab12')
    expect(describeDestination({ label: 'My wallet', address })).toBe(
      'My wallet, 0xab12...ab12'
    )
  })
})

// The test cases of https://eips.ethereum.org/EIPS/eip-55
const EIP_55 = {
  capitals: [
    '0x52908400098527886E0F7030069857D2E4169EE7',
    '0x8617E340B3D01FA5F11F306F4090FD50E238070D',
  ],
  small: [
    '0xde709f2102306220921060314715629080e2fb77',
    '0x27b1fdb04752bbc536007a920d24acb045561c26',
  ],
  mixed: [
    '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
    '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
    '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB',
    '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb',
  ],
}

describe('the checksum of an address', () => {
  const all = Object.values(EIP_55).flat()

  it.each(all)('gives %s its capitals, however it is written', (example) => {
    expect(checksumAddress(example.toLowerCase())).toBe(example)
    expect(checksumAddress(example.toUpperCase())).toBe(example)
  })

  it.each(all)('takes %s, and keeps it in lower case', (example) => {
    const kept = { ok: true, address: example.toLowerCase() }
    expect(checkAddress(example)).toEqual(kept)
    expect(checkAddress(` ${example} `)).toEqual(kept)
    expect(checkAddress(example.toLowerCase())).toEqual(kept)
    expect(checkAddress(example.toUpperCase())).toEqual(kept)
  })

  it.each(EIP_55.mixed)('refuses %s with one character changed', (example) => {
    const typo = {
      ok: false,
      message: 'This address has a typo. Copy it again.',
    }
    const last = example.at(-1) === 'e' ? 'd' : 'e'
    expect(checkAddress(example.slice(0, -1) + last)).toEqual(typo)
    // One letter in the other case, and all else right
    const at = example.search(/[a-f]/)
    expect(
      checkAddress(
        example.slice(0, at) + example[at].toUpperCase() + example.slice(at + 1)
      )
    ).toEqual(typo)
  })
})

describe('a label', () => {
  it('keeps a short name, with its spaces tidied', () => {
    expect(checkLabel('  My   wallet ')).toEqual({
      ok: true,
      label: 'My wallet',
    })
    expect(checkLabel("Sam's savings (cold)")).toMatchObject({ ok: true })
    expect(checkLabel('Épargne 2')).toMatchObject({ ok: true })
  })

  it('refuses an empty name, a long one and marks that could be markup', () => {
    expect(checkLabel('   ')).toEqual({
      ok: false,
      message: 'Give the address a name.',
    })
    expect(checkLabel('a'.repeat(41))).toMatchObject({ ok: false })
    for (const text of ['<b>wallet</b>', 'wallet"', '-wallet', 'a\u0000b']) {
      expect(checkLabel(text), text).toMatchObject({ ok: false })
    }
  })
})

describe('the cool-off', () => {
  const added = new Date('2026-03-01T10:00:00.000Z')

  it('is a day unless told otherwise, and may be zero', () => {
    expect(DEFAULT_COOL_OFF_HOURS).toBe(24)
    expect(usableAfter(added, 24)).toEqual(new Date('2026-03-02T10:00:00.000Z'))
    expect(usableAfter(added, 0)).toEqual(added)
    expect(() => usableAfter(added, -1)).toThrow(RangeError)
    expect(() => usableAfter(added, 1.5)).toThrow(RangeError)
  })

  it('makes an address usable at the moment it ends, and a removed one never', () => {
    const facts = { usableAfter: usableAfter(added, 24), removedAt: null }
    expect(destinationUseAt(facts, new Date('2026-03-02T09:59:59.999Z'))).toBe(
      'cooling_off'
    )
    expect(destinationUseAt(facts, new Date('2026-03-02T10:00:00.000Z'))).toBe(
      'usable'
    )
    expect(
      destinationUseAt(
        { ...facts, removedAt: added },
        new Date('2026-04-01T00:00:00.000Z')
      )
    ).toBe('removed')
  })
})

describe('the limits of a send to an address', () => {
  it('are in the stablecoin, with its six decimals', () => {
    expect(checkTransferAmount('withdrawal', 'ACUSD', 1_000000n)).toEqual({
      ok: true,
    })
    expect(checkTransferAmount('withdrawal', 'ACUSD', 999999n)).toEqual({
      ok: false,
      code: 'TOO_SMALL',
      message: 'The smallest withdrawal is 1.00 ACUSD.',
    })
  })
})
