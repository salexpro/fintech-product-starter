import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'

/**
 * A withdrawal destination: an address outside the platform that a
 * customer sends ACUSD to. The customer adds it, behind step-up, and
 * it can be used only once a cool-off has passed. Someone who took
 * over the account cannot add an address and empty the balance to it
 * in the same minute, and the real owner has time to notice.
 *
 * An address is `0x` and 40 hexadecimal characters. It is stored in lower
 * case, and shown with the capitals of its checksum (EIP-55).
 */
export const DESTINATION_KINDS = ['chain_address'] as const
export type DestinationKind = (typeof DESTINATION_KINDS)[number]

const ADDRESS = /^0x[0-9a-f]{40}$/

/** The address in the one form it is stored and compared in. */
export function normalizeAddress(text: string): string {
  return text.trim().toLowerCase()
}

/**
 * The address with the capitals that are its checksum
 * (https://eips.ethereum.org/EIPS/eip-55): a letter is a capital when the
 * character at its place in the hash of the address is 8 or more.
 */
export function checksumAddress(address: string): string {
  const hex = normalizeAddress(address).slice(2)
  const hash = bytesToHex(keccak_256(utf8ToBytes(hex)))
  const shown = [...hex].map((character, index) =>
    parseInt(hash[index], 16) >= 8 ? character.toUpperCase() : character
  )
  return `0x${shown.join('')}`
}

/** An address in one case carries no checksum, so there is none to fail. */
function hasTypo(text: string): boolean {
  const hex = text.trim().slice(2)
  const mixed = /[a-f]/.test(hex) && /[A-F]/.test(hex)
  return mixed && checksumAddress(text).slice(2) !== hex
}

export type AddressCheck =
  { ok: true; address: string } | { ok: false; message: string }

/** Whether a text is an address a send can go to, and its stored form. */
export function checkAddress(text: string): AddressCheck {
  const address = normalizeAddress(text)
  if (!ADDRESS.test(address)) {
    return {
      ok: false,
      message:
        'An address is 0x followed by 40 characters from 0 to 9 and a to f.',
    }
  }
  // Nobody holds the address of all zeros: money sent there is gone
  if (/^0x0{40}$/.test(address)) {
    return { ok: false, message: 'This address cannot receive money.' }
  }
  if (hasTypo(text)) {
    return {
      ok: false,
      message: 'This address has a typo. Copy it again.',
    }
  }
  return { ok: true, address }
}

/** The longest label, in characters. */
export const DESTINATION_LABEL_MAX = 40

const LABEL = /^[\p{L}\p{N}][\p{L}\p{N} .'&()-]*$/u

export type LabelCheck =
  { ok: true; label: string } | { ok: false; message: string }

/**
 * Whether a label is one to keep: what the customer calls the address,
 * such as "My wallet". Letters, digits, spaces and a few marks, up to
 * 40 characters, so it can be shown anywhere without escaping.
 */
export function checkLabel(text: string): LabelCheck {
  const label = text.trim().replace(/\s+/g, ' ')
  if (label === '') return { ok: false, message: 'Give the address a name.' }
  if ([...label].length > DESTINATION_LABEL_MAX) {
    return {
      ok: false,
      message: `A name is at most ${DESTINATION_LABEL_MAX} characters.`,
    }
  }
  if (!LABEL.test(label)) {
    return {
      ok: false,
      message: "Use letters, digits, spaces and . ' & ( ) - only.",
    }
  }
  return { ok: true, label }
}

/** The cool-off when nothing else is set, in hours. */
export const DEFAULT_COOL_OFF_HOURS = 24

/** When an address added at `addedAt` can first be used. */
export function usableAfter(addedAt: Date, coolOffHours: number): Date {
  if (!Number.isInteger(coolOffHours) || coolOffHours < 0) {
    throw new RangeError(
      'The cool-off is a whole number of hours, zero or more'
    )
  }
  return new Date(addedAt.getTime() + coolOffHours * 3_600_000)
}

/** What a destination says about whether a send can go to it now. */
export interface DestinationFacts {
  usableAfter: Date
  removedAt: Date | null
}

export type DestinationUse = 'usable' | 'cooling_off' | 'removed'

export function destinationUseAt(
  destination: DestinationFacts,
  now: Date
): DestinationUse {
  if (destination.removedAt !== null) return 'removed'
  return destination.usableAfter.getTime() <= now.getTime()
    ? 'usable'
    : 'cooling_off'
}

/** The address cut short for a list: the start and the end. */
export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}...${address.slice(-4)}`
}

/** One line for a list or a select: the label and the short address. */
export function describeDestination(destination: {
  label: string
  address: string
}): string {
  return `${destination.label}, ${shortAddress(destination.address)}`
}
