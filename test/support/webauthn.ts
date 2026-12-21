import { isoCBOR } from '@simplewebauthn/server/helpers'
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto'

import type {
  PasskeyAssertion,
  PasskeyRegistration,
} from '~server/auth/adapter'

import { TEST_ORIGIN } from '../setup/test-auth'

/**
 * An authenticator in software. It makes real P-256 keys and real
 * signatures, over the bytes WebAuthn says to sign, so a test that
 * changes one thing about an answer has a valid signature over the
 * change. A refusal is then about that thing and not about a broken
 * signature.
 *
 * https://www.w3.org/TR/webauthn-3/#sctn-authenticator-data
 */

/** What a test can make the browser or the device say. */
export interface Ceremony {
  /** The page the browser says it is on. */
  origin?: string
  /** The site the device signs for. */
  rpId?: string
  /** Whether the device checked who holds it. True by default. */
  userVerified?: boolean
  /** How often the device says it was used. One more each time by default. */
  counter?: number
  /** Signs with another key than the passkey's. */
  forged?: boolean
}

const FLAG = {
  userPresent: 0x01,
  userVerified: 0x04,
  backupEligible: 0x08,
  backedUp: 0x10,
  attestedData: 0x40,
}

const sha256 = (data: Uint8Array | string) =>
  createHash('sha256').update(data).digest()
const base64url = (data: Uint8Array | string) =>
  Buffer.from(data).toString('base64url')
const newKey = () => generateKeyPairSync('ec', { namedCurve: 'P-256' })

export interface SoftwarePasskey {
  credentialId: string
  /** The answer to the options of an enrolment. */
  create(
    options: { challenge: string; rp: { id?: string } },
    ceremony?: Ceremony
  ): PasskeyRegistration
  /** The answer to the options of a sign-in or a step-up. */
  get(
    options: { challenge: string; rpId?: string },
    ceremony?: Ceremony
  ): PasskeyAssertion
}

/**
 * One passkey. A synced one, as phones and password managers make them,
 * always says its counter is zero.
 */
export function softwarePasskey({
  synced = false,
  idLength = 16,
} = {}): SoftwarePasskey {
  const id = randomBytes(idLength)
  const credentialId = base64url(id)
  const { publicKey, privateKey } = newKey()
  let used = 0

  const authenticatorData = (
    rpId: string,
    ceremony: Ceremony,
    attested?: Uint8Array
  ) => {
    let flags = FLAG.userPresent
    if (ceremony.userVerified ?? true) flags |= FLAG.userVerified
    if (synced) flags |= FLAG.backupEligible | FLAG.backedUp
    if (attested) flags |= FLAG.attestedData
    if (!synced) used += 1
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(ceremony.counter ?? used)
    return Buffer.concat([
      sha256(ceremony.rpId ?? rpId),
      Buffer.from([flags]),
      counter,
      attested ?? Buffer.alloc(0),
    ])
  }

  const clientData = (type: string, challenge: string, ceremony: Ceremony) =>
    Buffer.from(
      JSON.stringify({
        type,
        challenge,
        origin: ceremony.origin ?? TEST_ORIGIN,
        crossOrigin: false,
      })
    )

  const coseKey = (key: KeyObject) => {
    const { x, y } = key.export({ format: 'jwk' })
    // kty: EC2, alg: ES256, crv: P-256, x, y
    return isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, new Uint8Array(Buffer.from(x!, 'base64url'))],
        [-3, new Uint8Array(Buffer.from(y!, 'base64url'))],
      ])
    )
  }

  const envelope = { id: credentialId, rawId: credentialId } as const

  return {
    credentialId,

    create(options, ceremony = {}) {
      const length = Buffer.alloc(2)
      length.writeUInt16BE(id.length)
      const attested = Buffer.concat([
        // The model of the authenticator: none said
        Buffer.alloc(16),
        length,
        id,
        coseKey(publicKey),
      ])
      const authData = authenticatorData(options.rp.id!, ceremony, attested)
      return {
        ...envelope,
        type: 'public-key',
        response: {
          clientDataJSON: base64url(
            clientData('webauthn.create', options.challenge, ceremony)
          ),
          attestationObject: base64url(
            isoCBOR.encode(
              new Map<string, string | Uint8Array | Map<string, string>>([
                ['fmt', 'none'],
                ['attStmt', new Map<string, string>()],
                ['authData', new Uint8Array(authData)],
              ])
            )
          ),
          transports: ['internal', 'a-transport-from-the-future'],
        },
      }
    },

    get(options, ceremony = {}) {
      const authData = authenticatorData(options.rpId!, ceremony)
      const client = clientData('webauthn.get', options.challenge, ceremony)
      return {
        ...envelope,
        type: 'public-key',
        response: {
          clientDataJSON: base64url(client),
          authenticatorData: base64url(authData),
          signature: base64url(
            sign(
              'sha256',
              Buffer.concat([authData, sha256(client)]),
              ceremony.forged ? newKey().privateKey : privateKey
            )
          ),
        },
      }
    },
  }
}
