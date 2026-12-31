'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { ContentState, Skeleton, StepUpButton } from '@acme/ui'
import { ErrorWords } from '~components/auth/ErrorWords'
import { BACKUP_CODE_COUNT } from '~domain/recovery/backup-codes'
import { $api } from '~lib/api/client'
import { createIdempotencyKeys } from '~lib/api/idempotency'
import { readPolicy, writePolicy } from '~lib/api/query-policy'
import { isStepUpCancelled } from '~lib/auth/step-up-ui'

import { BackupCodeList } from './BackupCodeList'
import {
  BACKUP_CODES_ROUTE,
  renewBackupCodes,
  type RenewRequest,
} from './renew-backup-codes'

const codesQueryOptions = $api.queryOptions(
  'get',
  BACKUP_CODES_ROUTE,
  {},
  readPolicy('getBackupCodes')
)

/** So few that the person should make new ones. */
const FEW = 3

/** How many codes are left, in words. Null for a person who has none. */
function leftWords(codes: { left: number } | null): string {
  if (codes === null) return 'You have no backup codes yet.'
  const { left } = codes
  if (left === 0) return 'You have used them all.'
  const words = `${left} of ${BACKUP_CODE_COUNT} left.`
  return left <= FEW ? `${words} Make new ones before you run out.` : words
}

/**
 * The backup codes of a person with an authenticator app: how many are left,
 * and new ones, for a fresh code. New ones end the old.
 */
export function BackupCodes() {
  const queryClient = useQueryClient()
  const [keys] = useState(() => createIdempotencyKeys<RenewRequest>())
  const [shown, setShown] = useState<readonly string[] | null>(null)
  const { data, status, refetch } = useQuery(codesQueryOptions)

  const renew = useMutation({
    ...writePolicy('renewBackupCodes'),
    mutationFn: () => renewBackupCodes(keys),
    onSuccess: async (made) => {
      if (made?.backupCodes) setShown(made.backupCodes)
      await queryClient.invalidateQueries({
        queryKey: codesQueryOptions.queryKey,
      })
    },
  })

  if (shown) {
    return <BackupCodeList codes={shown} onSaved={() => setShown(null)} />
  }
  if (!data) {
    return (
      <ContentState
        status={status === 'error' ? 'error' : 'loading'}
        minHeight={96}
        loading={<Skeleton className="h-10 w-48" />}
        loadingLabel="Loading your backup codes"
        error={{
          title: 'Your backup codes could not be loaded',
          onRetry: () => void refetch(),
        }}
      />
    )
  }

  const cancelled = isStepUpCancelled(renew.error)
  // The first answer was lost on the way, and a repeat has no codes in it
  const isLost = renew.isSuccess && renew.data?.backupCodes === null
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-body-sm">{leftWords(data.backupCodes)}</p>
      <StepUpButton
        variant="outline"
        loading={renew.isPending}
        onClick={() => renew.mutate()}
      >
        {data.backupCodes ? 'Make new codes' : 'Make backup codes'}
      </StepUpButton>
      {data.backupCodes && (
        <p className="text-caption text-fg-subtle">
          New codes end the ones you have.
        </p>
      )}
      <p aria-live="polite" className="text-body-sm text-fg-muted empty:-mt-3">
        {cancelled && 'Nothing was changed.'}
        {isLost && 'The new codes got lost on the way. Make them once more.'}
      </p>
      {renew.isError && !cancelled && (
        <p role="alert" className="text-body-sm text-danger-100">
          <ErrorWords error={renew.error} />
        </p>
      )}
    </div>
  )
}
