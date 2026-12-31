'use client'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'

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
import type { Permission } from '~domain/authz/permissions'
import type { GateAnswer } from '~domain/ops/gate'
import { PermissionGate } from '~components/auth/PermissionGate'
import { useMe } from '~components/auth/use-me'
import { handleWriteConflict, type WriteConflict } from '~lib/api/conflict'
import { errorMessage } from '~lib/api/errors'
import {
  createIdempotencyKeys,
  type IdempotencyHeaders,
} from '~lib/api/idempotency'
import type { OperationId } from '~lib/api/operations.gen'
import { writePolicy } from '~lib/api/query-policy'
import { useSubmitGuard } from '~lib/api/submit-guard'
import { sendWrite } from '~lib/api/write'
import { stepUpStore } from '~lib/auth/step-up-store'
import { isStepUpCancelled } from '~lib/auth/step-up-ui'
import { ensureStepUp, stepUpScopeOfOperation } from '~lib/auth/with-step-up'

/**
 * An action a member of staff takes on a record in the ops console:
 * release a hold, resolve a transfer, requeue an event.
 *
 * The record's gate says whether it is open (src/domain/ops/gate.ts).
 * The server asks the same gate when the write arrives, so this only
 * shows what the server would answer.
 *
 * - **Not allowed.** The button is disabled, with the gate's sentence
 *   as text next to it, not only in a tooltip. Two buttons closed for
 *   the same reason share one sentence, and each is described by it.
 * - **Step-up.** When the operation's route asks for a fresh code, the
 *   button is a StepUpButton. Where a code covers a while it is asked for
 *   before anything is sent. Where it is good for one request, the server
 *   refuses the first try and does nothing, the code is asked for that
 *   request, and it goes again (withStepUp). Which routes ask comes from
 *   the generated API list.
 * - **Confirm.** An action can ask first, in a dialog, with a required
 *   note chosen from a fixed list. Never free text: the note is stored
 *   in tables that cannot be edited.
 * - **The write.** The body carries the record's `version` as
 *   `expectedVersion`, and the request an idempotency key from its
 *   content, so pressing again after a failure repeats the same
 *   request.
 * - **The answer.** Success is shown only after the server answers. A
 *   copy that was stale loads the record again and says it changed
 *   while the person was looking. A business refusal shows the code's
 *   message, brings the screen up to date and is not sent again.
 *   Anything else is shown as it is, and can be tried again.
 *
 * One action of a record is sent at a time. Every notice is said
 * through the screen's live region. When an answer closes the action
 * whose button had focus, focus moves to `focusOnClose`: the heading
 * of the record's actions (ActionsSection), so the answer said next to
 * the buttons is on screen.
 */

/** The note an action asks for in its dialog, from a fixed list. */
export interface OpsActionNote<Note extends string> {
  label: string
  placeholder?: string
  options: readonly { value: Note; label: string }[]
  /** What to say when none was chosen. */
  missing: string
}

export interface OpsActionConfirm<Note extends string> {
  title: ReactNode
  description?: ReactNode
  /** The dialog's button. The action's label by default. */
  confirmLabel?: string
  /** `danger` for an action that cannot be undone. */
  tone?: 'default' | 'danger'
  note?: OpsActionNote<Note>
}

/** The body as this file handles it, whatever the action's note. */
type WriteBody = { expectedVersion: number; note?: string }

/** What the write sends: the version looked at, and the note when asked. */
export type OpsActionBody<Note extends string = never> = [Note] extends [never]
  ? { expectedVersion: number }
  : { expectedVersion: number; note: Note }

export interface OpsActionSpec<Note extends string = string, Result = unknown> {
  /** Unique among the actions of the record. */
  id: string
  /** What the button says, such as "Release". */
  label: string
  /**
   * Words added to the button's name for a screen reader, and not shown,
   * such as the row a button of a list belongs to: Pause, order.created.
   */
  hiddenLabel?: string
  /**
   * What the action does to the record and the money, in a sentence or two.
   * With it on any action of a record, each has a line of its own: the words
   * first, and the button at the end of the line they are about.
   */
  description?: ReactNode
  /** The answer of the record's gate for this action, from the API. */
  gate: GateAnswer
  /**
   * The operation the action sends. It keys the write, and says whether
   * the route asks for step-up.
   */
  operationId: OperationId
  variant?: 'primary' | 'secondary' | 'outline' | 'danger'
  /** `sm` for a button in the row of a table. */
  size?: 'sm' | 'md'
  confirm?: OpsActionConfirm<Note>
  /** Sends the write with the headers given, and returns the answer. */
  send(body: OpsActionBody<Note>, headers: IdempotencyHeaders): Promise<Result>
  /**
   * Takes in the answer, such as putting the record it holds in the
   * cache, before the success is shown. Without it the record is loaded
   * again.
   */
  onDone?(result: Result): void | Promise<void>
  /**
   * The answer holds a secret that is shown once. React Query keeps a
   * write's answer in its mutation cache for minutes, so this write is
   * kept for no time (gcTime 0) and reset once `onDone` has taken the
   * answer: it is then dropped at once.
   */
  answerHoldsSecret?: boolean
  /** What to say once the server has answered. */
  success: string
  /**
   * What to say by the answer, or undefined for `success`: the server
   * may only have filed the action for a second person.
   */
  saying?(result: Result): string | undefined
}

/**
 * Declares one action with its types worked out: the note's values
 * from its options, and the answer from `send`.
 */
export function opsAction<Note extends string = never, Result = unknown>(
  spec: OpsActionSpec<Note, Result>
): OpsActionSpec<Note, Result> {
  return spec
}

export interface OpsActionsProps {
  /** The record the actions are about. */
  record: { id: string; version: number }
  actions: readonly OpsActionSpec[]
  /** Loads the record again. Awaited after a stale copy. */
  refetch: () => Promise<unknown>
  /**
   * After a stale copy was loaded again: what to say instead of the
   * usual sentence, such as that a hold was decided meanwhile.
   */
  staleMessage?: () => string | undefined
  /** The id of the element that takes focus when an answer closes an action. */
  focusOnClose?: string
  /**
   * The permission the actions need, such as `ops:transfers:resolve`.
   * A person without it, such as an auditor, sees the reasons and no
   * buttons. Required, so a read-only role is never shown a button by
   * a screen that forgot it.
   */
  permission: Permission
  /** Shown to a person without the permission, when no gate says why. */
  readOnlyMessage?: string
}

type Notice = { tone: 'success' | 'info' | 'danger'; text: string }

const NOTICE_STYLES: Record<Notice['tone'], string> = {
  success: 'border-success-100 bg-success-10 text-success-100',
  info: 'border-border-strong bg-surface-muted text-fg',
  danger: 'border-danger-100 bg-danger-10 text-danger-100',
}

/** How long a closed action is waited for before focus is left alone. */
const WATCH_MS = 5_000

/** What the actions of one record share while one of them is sent. */
interface Group {
  record: { id: string; version: number }
  refetch: () => Promise<unknown>
  staleMessage?: () => string | undefined
  notify: (notice: Notice | null) => void
  /** Starts watching for the answer to close the action. */
  watch: (actionId: string) => void
  /**
   * A dialog opened, or has gone and given focus back. Until then focus
   * is the dialog's to give back.
   */
  dialogOpen: (open: boolean) => void
  guard: <T>(send: () => Promise<T>) => Promise<T | undefined>
  inFlight: boolean
  stepUpEnforced: boolean
}

/** Why each refused action is closed, one sentence per reason. */
function useRefusals(actions: readonly OpsActionSpec[]) {
  const base = useId()
  const sentences: { id: string; message: string }[] = []
  const describedBy: Record<string, string> = {}
  for (const { id, gate } of actions) {
    if (gate.allowed) continue
    const { message } = gate
    let sentence = sentences.find((known) => known.message === message)
    if (!sentence) {
      sentence = { id: `${base}-${sentences.length}`, message }
      sentences.push(sentence)
    }
    describedBy[id] = sentence.id
  }
  return { sentences, describedBy }
}

/**
 * The actions of one record, side by side, or on a line each with what it
 * does (`description`), with their reasons under them and one notice above
 * them.
 */
export function OpsActions({
  record,
  actions,
  refetch,
  staleMessage,
  focusOnClose,
  permission,
  readOnlyMessage = 'Your role can look at this and cannot change it.',
}: OpsActionsProps) {
  const me = useMe()
  const announce = useAnnounce()
  const focusAfter = useFocusAfter()
  const { guard, inFlight } = useSubmitGuard()
  const [notice, setNotice] = useState<Notice | null>(null)
  const refusals = useRefusals(actions)
  const watching = useRef<{
    actionId: string
    shown: string
    until: number
  } | null>(null)
  // State, not a ref: the check below runs on a render of this
  // component, and the last dialog going is often the last change
  const [dialogs, setDialogs] = useState(0)
  // What the screen shows of the record: its version and which actions
  // are open. An answer has arrived on screen once this changes.
  const shown = `${record.version}:${actions
    .map(({ gate }) => (gate.allowed ? 1 : 0))
    .join('')}`

  const notify = (next: Notice | null) => {
    setNotice(next)
    if (next) announce(next.text)
  }

  // After each render: once the screen shows the record as the answer
  // left it, and no dialog holds focus, move focus on if the answer
  // closed the action. Its button is disabled now, and focus would fall
  // to the page.
  //
  // A dialog that animates out is still on screen after it closes, and
  // gives focus back when it goes. The code dialog of step-up opens from
  // the confirm dialog, and gives focus back into it. So a dialog counts
  // as closed only once it has gone, and focus moves after every dialog
  // has done so.
  useEffect(() => {
    const watched = watching.current
    if (!watched || dialogs > 0) return
    if (Date.now() > watched.until) {
      watching.current = null
      return
    }
    if (shown === watched.shown) return
    watching.current = null
    const action = actions.find(({ id }) => id === watched.actionId)
    if (focusOnClose && action && !action.gate.allowed) {
      focusAfter(() => document.getElementById(focusOnClose))
    }
  })

  const group: Group = {
    record,
    refetch,
    staleMessage,
    notify,
    watch: (actionId) => {
      watching.current = { actionId, shown, until: Date.now() + WATCH_MS }
    },
    dialogOpen: (open) =>
      setDialogs((count) => Math.max(0, count + (open ? 1 : -1))),
    guard,
    inFlight,
    stepUpEnforced: me.data?.stepUpEnforced ?? true,
  }

  const reasons = refusals.sentences.map(({ id, message }) => (
    <p key={id} id={id} className="text-body-sm text-fg-muted">
      {message}
    </p>
  ))

  const words = useId()
  const controlOf = (action: OpsActionSpec) => (
    <OpsActionControl
      key={action.id}
      action={action}
      group={group}
      // What it does, and why it is closed: a button may be reached alone
      describedBy={
        [
          action.description && `${words}-${action.id}`,
          refusals.describedBy[action.id],
        ]
          .filter(Boolean)
          .join(' ') || undefined
      }
    />
  )

  const controls = (
    <div className="flex flex-col gap-3">
      {actions.some(({ description }) => description) ? (
        <ul className="flex flex-col divide-y divide-border">
          {actions.map((action) => (
            <li
              key={action.id}
              className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            >
              <div
                id={`${words}-${action.id}`}
                className="min-w-0 text-body-sm text-fg"
              >
                {action.description}
              </div>
              <div className="shrink-0">{controlOf(action)}</div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {actions.map(controlOf)}
        </div>
      )}
      {reasons}
    </div>
  )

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
        permission={permission}
        fallback={
          reasons.length > 0 ? (
            <div className="flex flex-col gap-2">{reasons}</div>
          ) : (
            <p className="text-body-sm text-fg-muted">{readOnlyMessage}</p>
          )
        }
      >
        {controls}
      </PermissionGate>
    </div>
  )
}

/** One action of a record, alone. */
export function OpsAction({
  action,
  ...props
}: Omit<OpsActionsProps, 'actions'> & { action: OpsActionSpec }) {
  return <OpsActions actions={[action]} {...props} />
}

/** The button of one action, its dialog, and the write it sends. */
function OpsActionControl({
  action,
  group,
  describedBy,
}: {
  action: OpsActionSpec
  group: Group
  describedBy?: string
}) {
  const queryClient = useQueryClient()
  const scope = stepUpScopeOfOperation(action.operationId)
  const note = action.confirm?.note
  const [keys] = useState(() => createIdempotencyKeys<WriteBody>())
  const [verifying, setVerifying] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [chosen, setChosen] = useState('')
  // What the dialog says about its last failed press. Undefined leaves
  // it to the dialog's own words; null says nothing, once the message
  // no longer applies.
  const [dialogError, setDialogError] = useState<string | null | undefined>()
  // The confirm in flight, so a second click waits for its answer and
  // the dialog closes only once the server has answered
  const confirmInFlight = useRef<Promise<void> | undefined>(undefined)
  // The version the person decided on: the one shown when the dialog
  // opened. A refetch behind the dialog, on window focus for one, must
  // not move it, or the server could not tell the copy was stale.
  const [openedOn, setOpenedOn] = useState(group.record.version)

  useSyncExternalStore(
    stepUpStore.subscribe,
    stepUpStore.getSnapshot,
    stepUpStore.getSnapshot
  )

  const write = useMutation({
    ...writePolicy(action.operationId, group.record.id),
    ...(action.answerHoldsSecret ? { gcTime: 0 } : {}),
    mutationFn: (body: WriteBody) =>
      sendWrite({
        keys,
        request: body,
        scope,
        // The note is there exactly when the action asks for one
        send: (headers) => action.send(body as OpsActionBody<string>, headers),
      }),
  })

  const tell = (conflict: WriteConflict) => {
    if (conflict.kind === 'stale') {
      // Loaded again before this is called
      group.notify({
        tone: 'info',
        text: group.staleMessage?.() ?? conflict.message,
      })
      return
    }
    group.notify({ tone: 'danger', text: conflict.message })
    // Not sent again. The screen is brought up to date, so the button
    // shows why it is closed now.
    void group.refetch()
  }

  /**
   * Asks for a code if the route needs one, sends, and says what the
   * server answered. Resolves once the person has been told. Throws
   * only what the dialog should show and keep itself open for.
   */
  const run = async (body: WriteBody) => {
    group.notify(null)
    try {
      // A code that covers a while is asked for before anything is sent,
      // unless the kill switch is on
      if (scope && group.stepUpEnforced) {
        setVerifying(true)
        await ensureStepUp(scope)
        setVerifying(false)
      }
      const result = await write.mutateAsync(body)
      // An action changes more than its record: the records beside it, the
      // lists, what the home counts. All that is kept of the console is read
      // again when it is next shown
      await queryClient.invalidateQueries({ refetchType: 'none' })
      if (action.onDone) await action.onDone(result)
      else await group.refetch()
      if (action.answerHoldsSecret) write.reset()
      // What was only asked for does not look like what was done
      const said = action.saying?.(result)
      group.notify({
        tone: said ? 'info' : 'success',
        text: said ?? action.success,
      })
      group.watch(action.id)
    } catch (error) {
      setVerifying(false)
      if (isStepUpCancelled(error)) {
        if (action.confirm) {
          setDialogError('Nothing was done. Verify it is you to continue.')
          throw error
        }
        return
      }
      const conflict = await handleWriteConflict(error, {
        refetch: group.refetch,
        tell,
      })
      if (conflict) {
        group.watch(action.id)
        return
      }
      if (action.confirm) {
        setDialogError(errorMessage(error))
        throw error
      }
      group.notify({ tone: 'danger', text: errorMessage(error) })
    }
  }

  const onConfirm = () => {
    // A press on a dialog that is closing, after its confirm went
    // through: the decision was made and sent once
    if (!confirming) return confirmInFlight.current ?? Promise.resolve()
    confirmInFlight.current ??= group
      .guard(async () => {
        // A new press: whatever it fails with is said, not kept quiet
        setDialogError(undefined)
        if (note && !note.options.some(({ value }) => value === chosen)) {
          setDialogError(note.missing)
          throw new Error('No note')
        }
        await run(
          note
            ? { expectedVersion: openedOn, note: chosen }
            : { expectedVersion: openedOn }
        )
      })
      .then(() => undefined)
      .finally(() => {
        confirmInFlight.current = undefined
      })
    return confirmInFlight.current
  }

  const onClick = () => {
    if (action.confirm) {
      group.notify(null)
      setDialogError(undefined)
      setOpenedOn(group.record.version)
      setConfirming(true)
      group.dialogOpen(true)
      return
    }
    void group.guard(() => run({ expectedVersion: group.record.version }))
  }

  const closed = !action.gate.allowed
  const busy = write.isPending || verifying
  const button = scope ? (
    <StepUpButton
      variant={action.variant ?? 'primary'}
      size={action.size}
      verified={stepUpStore.has(scope)}
      verifying={verifying}
      loading={write.isPending}
      // The action in flight keeps focus while it waits; the others
      // wait for it
      disabled={closed || (group.inFlight && !busy && !confirming)}
      aria-describedby={describedBy}
      onClick={onClick}
    >
      {action.label}
      {action.hiddenLabel && (
        <span className="sr-only"> {action.hiddenLabel}</span>
      )}
    </StepUpButton>
  ) : (
    <Button
      variant={action.variant ?? 'primary'}
      size={action.size}
      loading={!action.confirm && write.isPending}
      disabled={closed || (group.inFlight && !busy && !confirming)}
      aria-describedby={describedBy}
      onClick={onClick}
    >
      {action.label}
      {action.hiddenLabel && (
        <span className="sr-only"> {action.hiddenLabel}</span>
      )}
    </Button>
  )

  return (
    <>
      {button}
      {action.confirm && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          // Gone, after its exit and after the code dialog it opened
          onCloseAutoFocus={() => group.dialogOpen(false)}
          title={action.confirm.title}
          description={action.confirm.description}
          confirmLabel={action.confirm.confirmLabel ?? action.label}
          tone={action.confirm.tone}
          onConfirm={onConfirm}
          errorMessage={dialogError}
        >
          {note && (
            <Field label={note.label} required>
              <Select
                value={chosen}
                onValueChange={(value) => {
                  // The message was about the last press. Null takes it
                  // away; undefined would show the dialog's own "did
                  // not go through", though nothing was sent.
                  setDialogError(null)
                  setChosen(value)
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder={note.placeholder} />
                </SelectTrigger>
                <SelectContent>
                  {note.options.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
        </ConfirmDialog>
      )}
    </>
  )
}
