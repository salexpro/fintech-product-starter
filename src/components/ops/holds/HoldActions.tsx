'use client'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useRef, useState, useSyncExternalStore } from 'react'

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
  useAnnounce,
  useFocusAfter,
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
import { useSubmitGuard } from '~lib/api/submit-guard'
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

/**
 * What a person is told when their copy was old and the hold was
 * decided in the meantime. Asking them to decide again would be wrong:
 * a hold is decided once.
 */
function decidedMeanwhileMessage(
  state: Exclude<Hold['state'], 'open'>
): string {
  return `This hold was ${state} while you were looking at it. The latest version is shown now. There is nothing left to decide.`
}

const NOTICE_STYLES: Record<Notice['tone'], string> = {
  success: 'border-success-100 bg-success-10 text-success-100',
  info: 'border-border-strong bg-surface-muted text-fg',
  danger: 'border-danger-100 bg-danger-10 text-danger-100',
}

/**
 * Why each refused action is closed, as sentences to show under the
 * buttons. Two actions closed for the same reason share one sentence,
 * and each button is described by the sentence that applies to it.
 */
function useRefusals(actions: Record<'release' | 'reject', HoldActionAnswer>) {
  const base = useId()
  const messages: string[] = []
  const describedBy: Partial<Record<'release' | 'reject', string>> = {}
  for (const action of ['release', 'reject'] as const) {
    const answer = actions[action]
    if (answer.allowed) continue
    let index = messages.indexOf(answer.message)
    if (index === -1) index = messages.push(answer.message) - 1
    describedBy[action] = `${base}-${index}`
  }
  return {
    describedBy,
    sentences: messages.map((message, index) => ({
      id: `${base}-${index}`,
      message,
    })),
  }
}

/**
 * Release and Reject for one hold, each disabled with the gate's reason
 * when the server would refuse it. Release asks for an authenticator
 * code first. Reject asks for a reason from the fixed list.
 *
 * A write that was decided on an old copy is refused with STALE_RECORD.
 * The hold is then loaded again and the page stays where it was. The
 * person is told that someone decided it while they were looking, when
 * the fresh copy is decided, or that it changed and to decide again,
 * when it is still open. A business
 * refusal, such as a hold someone else decided a moment ago, shows its
 * reason and is not sent again.
 *
 * One decision is sent at a time: two clicks in one frame, on Release
 * or on the dialog's Reject, send one request.
 *
 * Every notice is said through the screen's live region, which is
 * mounted before it and stays. When an answer leaves both buttons
 * closed, focus moves to the hold's heading (`headingId`, with
 * tabIndex={-1}): the button that had it is disabled now, and focus
 * would fall to the page.
 */
export function HoldActions({
  hold,
  headingId,
}: {
  hold: Hold
  headingId: string
}) {
  const queryClient = useQueryClient()
  const me = useMe()
  const announce = useAnnounce()
  const focusAfter = useFocusAfter()
  const [notice, setNoticeState] = useState<Notice | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [note, setNote] = useState<HoldRejectNote | ''>('')
  const [rejectError, setRejectError] = useState<string | undefined>()
  const { guard, inFlight } = useSubmitGuard()
  // The rejection in flight, so a second confirm waits for its answer
  // and the dialog closes only once the server has answered
  const rejectInFlight = useRef<Promise<void> | undefined>(undefined)
  // Whether the last answer closed both buttons, and whether to move
  // focus to the heading once the reject dialog has closed
  const actionsClosed = useRef(false)
  const focusHeadingOnClose = useRef(false)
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

  const setNotice = (next: Notice | null) => {
    setNoticeState(next)
    if (next) announce(next.text)
  }
  const focusHeading = () =>
    focusAfter(() => document.getElementById(headingId))

  const refusals = useRefusals(hold.actions)
  const detail = holdQueryOptions(hold.id)
  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const afterDecision = async (decided: Hold) => {
    queryClient.setQueryData(detail.queryKey, decided)
    await queryClient.invalidateQueries({ queryKey: holdListsKey })
  }
  const tell = (conflict: WriteConflict) => {
    if (conflict.kind === 'stale') {
      // Loaded again before this is called, so this is the fresh copy
      const fresh = queryClient.getQueryData<Hold>(detail.queryKey)
      actionsClosed.current = fresh !== undefined && fresh.state !== 'open'
      setNotice({
        tone: 'info',
        text:
          fresh && fresh.state !== 'open'
            ? decidedMeanwhileMessage(fresh.state)
            : conflict.message,
      })
      return
    }
    // A hold that refuses a decision is decided, or closed to this person
    actionsClosed.current = true
    setNotice({ tone: 'danger', text: conflict.message })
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
        text: 'Released. The transfer goes on to its next step.',
      })
      focusHeading()
    } catch (error) {
      setVerifying(false)
      if (isStepUpCancelled(error)) return
      actionsClosed.current = false
      const conflict = await handleWriteConflict(error, { refetch, tell })
      if (!conflict) setNotice({ tone: 'danger', text: errorMessage(error) })
      else if (actionsClosed.current) focusHeading()
    }
  }

  const sendReject = async () => {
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
      focusHeadingOnClose.current = true
    } catch (error) {
      actionsClosed.current = false
      const conflict = await handleWriteConflict(error, { refetch, tell })
      // The dialog closes, and the page says what changed. While the
      // hold is still open, the dialog gives focus back to Reject.
      if (conflict) {
        focusHeadingOnClose.current = actionsClosed.current
        return
      }
      // Anything else keeps the dialog open, to try again
      setRejectError(errorMessage(error))
      throw error
    }
  }

  const onReject = () => {
    rejectInFlight.current ??= guard(sendReject)
      .then(() => undefined)
      .finally(() => {
        rejectInFlight.current = undefined
      })
    return rejectInFlight.current
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Seen here, and heard through the live region */}
      {notice && (
        <p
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
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <StepUpButton
              verified={stepUpStore.has(releaseScope)}
              verifying={verifying}
              loading={release.isPending}
              disabled={!hold.actions.release.allowed}
              aria-describedby={refusals.describedBy.release}
              onClick={() => void guard(onRelease)}
            >
              Release
            </StepUpButton>
            <Button
              variant="outline"
              disabled={!hold.actions.reject.allowed || inFlight}
              aria-describedby={refusals.describedBy.reject}
              onClick={() => {
                setNotice(null)
                setRejectError(undefined)
                setRejecting(true)
              }}
            >
              Reject
            </Button>
          </div>
          {refusals.sentences.map(({ id, message }) => (
            <p key={id} id={id} className="text-body-sm text-fg-muted">
              {message}
            </p>
          ))}
        </div>
      </PermissionGate>

      <ConfirmDialog
        open={rejecting}
        onOpenChange={(open) => {
          setRejecting(open)
          // Reject is disabled now and cannot take focus back
          if (!open && focusHeadingOnClose.current) {
            focusHeadingOnClose.current = false
            focusHeading()
          }
        }}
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
