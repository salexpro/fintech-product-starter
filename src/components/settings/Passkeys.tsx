'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound } from 'lucide-react'
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react'

import {
  Button,
  ConfirmDialog,
  ContentState,
  Field,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  StepUpButton,
  useAnnounce,
  useFocusAfter,
  useHydrated,
} from '@acme/ui'
import { ErrorWords } from '~components/auth/ErrorWords'
import { MAX_PASSKEYS, PASSKEY_NAME_MAX } from '~domain/passkeys/passkey'
import { $api, api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { readPolicy, writePolicy } from '~lib/api/query-policy'
import type { ApiPasskey } from '~lib/api/types'
import { sendWrite } from '~lib/api/write'
import {
  createPasskey,
  PasskeyError,
  passkeyMessage,
  usePasskeySupport,
} from '~lib/auth/passkeys'
import { stepUpStore } from '~lib/auth/step-up-store'
import { isStepUpCancelled } from '~lib/auth/step-up-ui'
import { stepUpScopeFor } from '~lib/auth/with-step-up'

const OPTIONS_ROUTE = '/api/v1/me/passkeys/options'
const REMOVE_ROUTE = '/api/v1/me/passkeys/{passkeyId}/remove'
const addScope = stepUpScopeFor(OPTIONS_ROUTE, 'post')
const removeScope = stepUpScopeFor(REMOVE_ROUTE, 'post')

const passkeysQueryOptions = $api.queryOptions(
  'get',
  '/api/v1/me/passkeys',
  {},
  readPolicy('listPasskeys')
)

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' })
const serverDateFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeZone: 'UTC',
})

/**
 * A day. The server does not know the zone of the reader, so it writes the
 * day in UTC, and the browser writes its own once the page is live.
 */
function Day({ at }: { at: string }) {
  const format = useHydrated() ? dateFormat : serverDateFormat
  return <time dateTime={at}>{format.format(new Date(at))}</time>
}

/** After a change: the list, and the ways the step-up dialog offers. */
function useReload() {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: passkeysQueryOptions.queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: $api.queryOptions('get', '/api/v1/step-up/methods', {})
          .queryKey,
      }),
    ])
}

/** The form that gives a passkey another name, in place of its row. */
function RenameForm({
  passkey,
  nameChoices,
  onClose,
}: {
  passkey: ApiPasskey
  nameChoices: readonly string[] | null
  onClose: () => void
}) {
  const reload = useReload()
  const announce = useAnnounce()
  const [keys] = useState(() => createIdempotencyKeys<{ name: string }>())
  const [name, setName] = useState(
    !nameChoices || nameChoices.includes(passkey.name) ? passkey.name : ''
  )
  const rename = useMutation({
    ...writePolicy('renamePasskey', passkey.id),
    mutationFn: (request: { name: string }) =>
      sendWithIdempotencyKey(keys, request, async (header) => {
        const { data } = await api.PATCH('/api/v1/me/passkeys/{passkeyId}', {
          params: { path: { passkeyId: passkey.id }, header },
          body: request,
        })
        return data
      }),
    onSuccess: async (_, request) => {
      announce(`Renamed to ${request.name}.`)
      await reload()
      onClose()
    },
  })

  // The form appears because Rename was pressed, so it takes the focus
  const trigger = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => (trigger.current ?? input.current)?.focus(), [])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (rename.isPending || !name.trim()) return
    rename.mutate({ name: name.trim() })
  }

  return (
    <form
      noValidate
      onSubmit={submit}
      className="flex w-full flex-wrap items-end gap-3"
    >
      <Field
        label="Name"
        className="min-w-48 flex-1"
        error={
          rename.isError ? (
            <span role="alert">
              <ErrorWords error={rename.error} />
            </span>
          ) : undefined
        }
      >
        {nameChoices ? (
          <Select value={name} onValueChange={setName}>
            <SelectTrigger ref={trigger}>
              <SelectValue placeholder="Choose a name" />
            </SelectTrigger>
            <SelectContent>
              {nameChoices.map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {choice}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input
            ref={input}
            value={name}
            maxLength={PASSKEY_NAME_MAX}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <div className="flex gap-2">
        <Button
          type="submit"
          loading={rename.isPending}
          disabled={!name.trim()}
        >
          Save
        </Button>
        <Button variant="ghost" disabled={rename.isPending} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

/** One passkey, with its name to change and a way to remove it. */
function PasskeyRow({
  passkey,
  nameChoices,
  onRemoved,
}: {
  passkey: ApiPasskey
  nameChoices: readonly string[] | null
  onRemoved: (passkey: ApiPasskey) => void
}) {
  const reload = useReload()
  const focusAfter = useFocusAfter()
  const [keys] = useState(() => createIdempotencyKeys<{ id: string }>())
  const [renaming, setRenaming] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const renameButton = useRef<HTMLButtonElement>(null)

  const remove = useMutation({
    ...writePolicy('removePasskey', passkey.id),
    mutationFn: () =>
      sendWrite({
        keys,
        request: { id: passkey.id },
        scope: removeScope,
        send: async (header) => {
          const { data } = await api.POST(REMOVE_ROUTE, {
            params: { path: { passkeyId: passkey.id }, header },
          })
          return data
        },
      }),
    onSuccess: async () => {
      onRemoved(passkey)
      await reload()
    },
  })

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-4 first:border-t-0 first:pt-0">
      {renaming ? (
        <RenameForm
          passkey={passkey}
          nameChoices={nameChoices}
          onClose={() => {
            setRenaming(false)
            focusAfter(() => renameButton.current)
          }}
        />
      ) : (
        <>
          <span className="flex min-w-0 flex-col gap-1">
            <span className="text-body-sm font-medium [overflow-wrap:anywhere] text-fg">
              {passkey.name}
            </span>
            <span className="text-caption text-fg-muted">
              Added <Day at={passkey.createdAt} />.{' '}
              {passkey.synced
                ? 'Synced between your devices.'
                : 'On one device.'}
            </span>
          </span>
          <span className="flex gap-2">
            <Button
              ref={renameButton}
              variant="ghost"
              size="sm"
              aria-label={`Rename ${passkey.name}`}
              disabled={remove.isPending}
              onClick={() => setRenaming(true)}
            >
              Rename
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove ${passkey.name}`}
              loading={remove.isPending}
              onClick={() => setConfirming(true)}
            >
              Remove
            </Button>
          </span>
        </>
      )}
      {remove.isError && !isStepUpCancelled(remove.error) && (
        <p role="alert" className="w-full text-caption text-danger-100">
          <ErrorWords error={remove.error} />
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Remove ${passkey.name}?`}
        description="It stops working here at once. Your device keeps its copy, so delete it there too."
        confirmLabel="Remove"
        tone="danger"
        // The dialog goes first, and the code is asked for after it
        onConfirm={() => remove.mutate()}
      />
    </li>
  )
}

type Notice = { tone: 'info' | 'danger'; text: string }

/**
 * The person's passkeys, on the security page: the list, and adding,
 * renaming and removing one.
 *
 * Adding takes three steps: a code, for which the server gives a
 * challenge, then the browser's own prompt, then the server's check of
 * what the browser made. The passkey is on the list only after the
 * last. When the prompt is closed the challenge is kept, and pressing
 * the button again opens the prompt with no new code, until the
 * challenge runs out.
 *
 * With `nameChoices` a name is picked from that list and not typed, as
 * everywhere in the demo.
 */
export function Passkeys({
  canAdd,
  nameChoices = null,
}: {
  /** Whether the person has an authenticator app, which comes first. */
  canAdd: boolean
  nameChoices?: readonly string[] | null
}) {
  const reload = useReload()
  const announce = useAnnounce()
  const focusAfter = useFocusAfter()
  const listId = useId()
  const passkeys = useQuery(passkeysQueryOptions)
  const list = passkeys.data?.passkeys ?? []
  const supported = usePasskeySupport(canAdd)
  // The server cannot know, so it does not say that there are none
  const isLive = useHydrated()
  const [optionKeys] = useState(() =>
    createIdempotencyKeys<Record<string, never>>()
  )
  const [addKeys] = useState(() => createIdempotencyKeys<string>())
  const [notice, setNotice] = useState<Notice | null>(null)
  // The challenge a code paid for and no passkey has answered yet
  const started = useRef<Awaited<ReturnType<typeof start>>>(undefined)

  useSyncExternalStore(
    stepUpStore.subscribe,
    stepUpStore.getSnapshot,
    stepUpStore.getSnapshot
  )

  const start = () =>
    sendWrite({
      keys: optionKeys,
      request: {},
      scope: addScope,
      send: async (header) => {
        const { data } = await api.POST(OPTIONS_ROUTE, { params: { header } })
        return data
      },
    })

  const add = useMutation({
    ...writePolicy('addPasskey'),
    mutationFn: async () => {
      const kept = started.current
      const challenge =
        kept && Date.parse(kept.expiresAt) > Date.now() ? kept : await start()
      if (!challenge) throw new Error('No answer')
      started.current = challenge
      const response = await createPasskey(challenge.options)
      // From here on the challenge is spent, whatever the server says
      started.current = undefined
      const { challengeId } = challenge
      return sendWithIdempotencyKey(addKeys, challengeId, async (header) => {
        const { data } = await api.POST('/api/v1/me/passkeys', {
          params: { header },
          body: { challengeId, response },
        })
        return data
      })
    },
    onMutate: () => setNotice(null),
    onSuccess: async () => {
      // The demo has no sign-in form to use it on
      const text = nameChoices
        ? 'Your passkey was added. Use it where a code is asked for.'
        : 'Your passkey was added. You can sign in with it, and use it in place of a code.'
      setNotice({ tone: 'info', text })
      announce(text)
      await reload()
    },
    onError: (error) => {
      if (isStepUpCancelled(error)) {
        return setNotice({ tone: 'info', text: 'Nothing was changed.' })
      }
      setNotice({
        tone: 'danger',
        text:
          error instanceof PasskeyError
            ? `${error.message} Nothing was added. You can try again now with no new code.`
            : passkeyMessage(error),
      })
    },
  })

  const onRemoved = (passkey: ApiPasskey) => {
    const text = `${passkey.name} was removed. Delete it on your device too. If someone else may have used it, sign out your other sessions below.`
    setNotice({ tone: 'info', text })
    announce(text)
    focusAfter(() => document.getElementById(listId))
  }

  return (
    <div id={listId} tabIndex={-1} className="flex flex-col gap-4 outline-none">
      <ContentState
        status={
          passkeys.isPending
            ? 'loading'
            : passkeys.isError
              ? 'error'
              : list.length === 0
                ? 'empty'
                : 'ready'
        }
        minHeight="4rem"
        loadingLabel="Loading your passkeys"
        loading={<Skeleton className="h-10 w-full" />}
        error={{
          title: 'Your passkeys did not load',
          description: errorMessage(
            passkeys.error,
            'Nothing was changed. Try again in a moment.'
          ),
          onRetry: () => void passkeys.refetch(),
        }}
        empty={{ icon: <KeyRound />, title: 'No passkeys yet' }}
      >
        <ul aria-label="Your passkeys" className="flex flex-col">
          {list.map((passkey) => (
            <PasskeyRow
              key={passkey.id}
              passkey={passkey}
              nameChoices={nameChoices}
              onRemoved={onRemoved}
            />
          ))}
        </ul>
      </ContentState>
      {!canAdd ? (
        <p className="text-body-sm text-fg-muted">
          Set up an authenticator app first. Its code protects adding a passkey,
          and it is your way in if you lose one.
        </p>
      ) : isLive && !supported ? (
        <p className="text-body-sm text-fg-muted">
          This browser has no passkeys, so none can be added here.
        </p>
      ) : list.length >= MAX_PASSKEYS ? (
        <p className="text-body-sm text-fg-muted">
          You have {MAX_PASSKEYS} passkeys, which is the most you can have.
        </p>
      ) : (
        <StepUpButton
          variant="outline"
          className="self-start"
          verified={stepUpStore.has(addScope)}
          loading={add.isPending}
          onClick={() => add.mutate()}
        >
          Add a passkey
        </StepUpButton>
      )}
      {notice && (
        <p
          role={notice.tone === 'danger' ? 'alert' : undefined}
          className={
            notice.tone === 'danger'
              ? 'text-body-sm text-danger-100'
              : 'text-body-sm text-fg-muted'
          }
        >
          {notice.text}
        </p>
      )}
    </div>
  )
}
