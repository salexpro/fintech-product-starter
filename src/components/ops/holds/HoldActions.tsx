'use client'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState, useSyncExternalStore, type ReactNode } from 'react'

import {
  Button,
  ConfirmDialog,
  Field,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StepUpButton,
} from '@acme/ui'
import {
  HOLD_REJECT_NOTE_LABELS,
  HOLD_REJECT_NOTES,
  isHoldRejectNote,
} from '~domain/compliance/holds'
import { PermissionGate } from '~components/auth/PermissionGate'
import { useMe } from '~components/auth/use-me'
import { api } from '~lib/api/client'
import { handleWriteConflict, type WriteConflict } from '~lib/api/conflict'
import { errorMessage } from '~lib/api/errors'
import { createIdempotencyKeys } from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'
import { sendWrite } from '~lib/api/write'
import { stepUpStore } from '~lib/auth/step-up-store'
import { isStepUpCancelled } from '~lib/auth/step-up-ui'
import { ensureStepUp, stepUpScopeFor } from '~lib/auth/with-step-up'

import {
  holdListsKey,
  holdQueryOptions,
  type Hold,
  type HoldActionAnswer,
  type HoldRejectNote,
} from './holds-query'

const RELEASE = '/api/ops/v1/holds/{holdId}/release'
const REJECT = '/api/ops/v1/holds/{holdId}/reject'
const releaseScope = stepUpScopeFor(RELEASE, 'post')

interface Notice {
  tone: 'success' | 'info' | 'danger'
  text: string
}

const NOTICE_STYLES: Record<Notice['tone'], string> = {
  success: 'border-success-100 bg-success-10 text-success-100',
  info: 'border-border-strong bg-surface-muted text-fg',
  danger: 'border-danger-100 bg-danger-10 text-danger-100',
}

/** A button with the gate's answer: disabled, and why, when it is not open. */
function Gated({
  answer,
  children,
}: {
  answer: HoldActionAnswer
  children: (props: { disabled: boolean; describedBy?: string }) => ReactNode
}) {
  const id = useId()
  const refused = answer.allowed ? null : answer
  return (
    <div
      className="flex flex-col gap-1.5"
      data-allowed={answer.allowed}
      data-reason={refused?.reason}
    >
      {children({
        disabled: refused !== null,
        describedBy: refused ? id : undefined,
      })}
      {refused && (
        <p id={id} className="text-body-sm text-fg-muted">
          {refused.message}
        </p>
      )}
    </div>
  )
}

/**
 * Release and Reject for one hold, each disabled with the gate's reason
 * when the server would refuse it. Release asks for an authenticator
 * code first. Reject asks for a reason from the fixed list.
 *
 * A write that was decided on an old copy is refused with STALE_RECORD.
 * The hold is then loaded again, the person is told that it changed
 * while they were looking, and the page stays where it was. A business
 * refusal, such as a hold someone else decided a moment ago, shows its
 * reason and is not sent again.
 */
export function HoldActions({ hold }: { hold: Hold }) {
  const queryClient = useQueryClient()
  const me = useMe()
  const [notice, setNotice] = useState<Notice | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState<HoldRejectNote | ''>('')
  const [rejectError, setRejectError] = useState<string | undefined>()
  const [keys] = useState(() => ({
    release: createIdempotencyKeys<{ expectedVersion: number }>(),
    reject: createIdempotencyKeys<{
      expectedVersion: number
      note: HoldRejectNote
    }>(),
  }))

  useSyncExternalStore(
    stepUpStore.subscribe,
    stepUpStore.getSnapshot,
    stepUpStore.getSnapshot
  )

  const detail = holdQueryOptions(hold.id)
  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const afterDecision = async (decided: Hold) => {
    queryClient.setQueryData(detail.queryKey, decided)
    await queryClient.invalidateQueries({ queryKey: holdListsKey })
  }
  const tell = (conflict: WriteConflict) => {
    setNotice({
      tone: conflict.kind === 'stale' ? 'info' : 'danger',
      text: conflict.message,
    })
    // A business refusal is not sent again. The screen is brought up to
    // date, so the buttons show why they are closed now.
    if (conflict.kind === 'business') void refetch()
  }

  const release = useMutation({
    ...writePolicy('releaseHold', hold.id),
    mutationFn: (request: { expectedVersion: number }) =>
      sendWrite({
        keys: keys.release,
        request,
        scope: releaseScope,
        send: async (header) => {
          const { data } = await api.POST(RELEASE, {
            params: { path: { holdId: hold.id }, header },
            body: request,
          })
          // A failure is thrown by the client, so an answer is here
          if (!data) throw new Error('No answer')
          return data
        },
      }),
  })

  const reject = useMutation({
    ...writePolicy('rejectHold', hold.id),
    mutationFn: (request: { expectedVersion: number; note: HoldRejectNote }) =>
      sendWrite({
        keys: keys.reject,
        request,
        send: async (header) => {
          const { data } = await api.POST(REJECT, {
            params: { path: { holdId: hold.id }, header },
            body: request,
          })
          // A failure is thrown by the client, so an answer is here
          if (!data) throw new Error('No answer')
          return data
        },
      }),
  })

  const onRelease = async () => {
    setNotice(null)
    try {
      // Asked before anything is sent, unless the kill switch is on
      if (me.data?.stepUpEnforced ?? true) {
        setVerifying(true)
        await ensureStepUp(releaseScope)
        setVerifying(false)
      }
      const decided = await release.mutateAsync({
        expectedVersion: hold.version,
      })
      await afterDecision(decided)
      setNotice({
        tone: 'success',
        text: 'Released. The movement goes ahead.',
      })
    } catch (error) {
      setVerifying(false)
      if (isStepUpCancelled(error)) return
      const conflict = await handleWriteConflict(error, { refetch, tell })
      if (!conflict) setNotice({ tone: 'danger', text: errorMessage(error) })
    }
  }

  const onReject = async () => {
    setNotice(null)
    if (!isHoldRejectNote(note)) {
      setRejectError('Choose why it is rejected.')
      throw new Error('No note')
    }
    try {
      const decided = await reject.mutateAsync({
        expectedVersion: hold.version,
        note,
      })
      await afterDecision(decided)
      setNotice({
        tone: 'success',
        text: 'Rejected. The money goes back to the customer.',
      })
    } catch (error) {
      const conflict = await handleWriteConflict(error, { refetch, tell })
      // The dialog closes, and the page says what changed
      if (conflict) return
      // Anything else keeps the dialog open, to try again
      setRejectError(errorMessage(error))
      throw error
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {notice && (
        <p
          role={notice.tone === 'danger' ? 'alert' : 'status'}
          className={`rounded-control border px-4 py-3 text-body-sm ${NOTICE_STYLES[notice.tone]}`}
        >
          {notice.text}
        </p>
      )}
      <PermissionGate
        permission="ops:holds:decide"
        fallback={
          <p className="text-body-sm text-fg-muted">
            {hold.actions.release.allowed
              ? 'Your role can look at holds but cannot decide them.'
              : hold.actions.release.message}
          </p>
        }
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <Gated answer={hold.actions.release}>
            {({ disabled, describedBy }) => (
              <StepUpButton
                verified={stepUpStore.has(releaseScope)}
                verifying={verifying}
                loading={release.isPending}
                disabled={disabled}
                aria-describedby={describedBy}
                onClick={() => void onRelease()}
              >
                Release
              </StepUpButton>
            )}
          </Gated>
          <Gated answer={hold.actions.reject}>
            {({ disabled, describedBy }) => (
              <Button
                variant="outline"
                disabled={disabled}
                aria-describedby={describedBy}
                onClick={() => {
                  setNotice(null)
                  setRejectError(undefined)
                  setRejecting(true)
                }}
              >
                Reject
              </Button>
            )}
          </Gated>
        </div>
      </PermissionGate>

      <ConfirmDialog
        open={rejecting}
        onOpenChange={setRejecting}
        title="Reject this hold?"
        description="The movement is refused and the money goes back to the customer. This cannot be undone."
        confirmLabel="Reject"
        tone="danger"
        onConfirm={onReject}
        errorMessage={rejectError}
      >
        <Field label="Why it is rejected" required>
          <Select
            value={note}
            onValueChange={(value) => {
              setRejectError(undefined)
              if (isHoldRejectNote(value)) setNote(value)
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Choose a reason" />
            </SelectTrigger>
            <SelectContent>
              {HOLD_REJECT_NOTES.map((value) => (
                <SelectItem key={value} value={value}>
                  {HOLD_REJECT_NOTE_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </ConfirmDialog>
    </div>
  )
}
