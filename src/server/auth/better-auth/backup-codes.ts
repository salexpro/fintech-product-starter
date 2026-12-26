import 'server-only'

import { and, eq, isNull, min, sql } from 'drizzle-orm'
import { randomBytes, scrypt } from 'node:crypto'

import {
  BACKUP_CODE_BYTES,
  BACKUP_CODE_COUNT,
  backupCodeFrom,
  readBackupCode,
} from '~domain/recovery/backup-codes'
import type { Executor, Tx } from '~server/db/client'
import { authBackupCode } from '~server/db/schema'

import { lockUser } from './user-lock'

/**
 * Backup codes, kept as hashes. The twoFactor plugin has some of its own and
 * keeps them encrypted, so the server can read them back, and it signs a
 * person in with one before anything else is written. Here a code is spent
 * in the transaction of what it lets through (ADR 0027).
 *
 * scrypt, and not a key: a code has 50 bits, which a plain hash would leave
 * to anybody with a copy of the table and some patience. It uses nothing of
 * AUTH_SECRET, so a code still works after that secret was replaced, when no
 * authenticator does (docs/runbooks/secret-rotation.md).
 *
 * All codes made together share a salt, so looking for one of them costs one
 * hash and not ten.
 */
const SALT_BYTES = 16
const HASH_BYTES = 32

const hashOf = (code: string, salt: string) =>
  new Promise<string>((resolve, reject) => {
    scrypt(code, Buffer.from(salt, 'base64url'), HASH_BYTES, (error, key) =>
      error ? reject(error) : resolve(key.toString('base64url'))
    )
  })

/**
 * Makes new codes and ends every one before them. They are in the answer and
 * nowhere else.
 */
export async function makeBackupCodes(
  tx: Tx,
  userId: string,
  now: Date
): Promise<string[]> {
  const codes = new Set<string>()
  while (codes.size < BACKUP_CODE_COUNT) {
    codes.add(backupCodeFrom(randomBytes(BACKUP_CODE_BYTES)))
  }
  const salt = randomBytes(SALT_BYTES).toString('base64url')
  const made = [...codes]
  const hashes = await Promise.all(made.map((code) => hashOf(code, salt)))

  // Two that ask at the same moment take turns, or both sets would stay
  await lockUser(tx, userId)
  await endBackupCodes(tx, userId)
  await tx
    .insert(authBackupCode)
    .values(hashes.map((hash) => ({ userId, salt, hash, createdAt: now })))
  return made
}

export async function endBackupCodes(tx: Tx, userId: string): Promise<void> {
  await tx.delete(authBackupCode).where(eq(authBackupCode.userId, userId))
}

/** How many still work and since when, or null for a person who has none. */
export async function backupCodesOf(
  db: Executor,
  userId: string
): Promise<{ left: number; madeAt: Date } | null> {
  const [row] = await db
    .select({
      left: sql`count(*) filter (where ${authBackupCode.usedAt} is null)`.mapWith(
        Number
      ),
      madeAt: min(authBackupCode.createdAt),
    })
    .from(authBackupCode)
    .where(eq(authBackupCode.userId, userId))
  return row.madeAt && { left: row.left, madeAt: row.madeAt }
}

/**
 * Spends a code of this person, and says whether there was one. It is one
 * statement, so of two that come with the same code at the same moment the
 * second waits, and finds it used. When `tx` is rolled back, the code is as
 * good as before.
 */
export async function spendBackupCode(
  tx: Tx,
  userId: string,
  typed: string,
  now: Date
): Promise<boolean> {
  const code = readBackupCode(typed)
  if (code === null) return false
  const [any] = await tx
    .select({ salt: authBackupCode.salt })
    .from(authBackupCode)
    .where(eq(authBackupCode.userId, userId))
    .limit(1)
  if (!any) return false
  const spent = await tx
    .update(authBackupCode)
    .set({ usedAt: now })
    .where(
      and(
        eq(authBackupCode.userId, userId),
        eq(authBackupCode.hash, await hashOf(code, any.salt)),
        isNull(authBackupCode.usedAt)
      )
    )
    .returning({ id: authBackupCode.id })
  return spent.length === 1
}
