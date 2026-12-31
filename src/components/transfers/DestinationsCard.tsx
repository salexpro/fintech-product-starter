'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Wallet } from 'lucide-react'
import { useId, useRef, useState, useSyncExternalStore } from 'react'
import type { z } from 'zod'

import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  ContentState,
  Field,
  Input,
  firstInvalidField,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  StepUpButton,
  useAnnounce,
  useFocusAfter,
} from '@acme/ui'
import { ActionGate } from '~components/auth/ActionGate'
import { ErrorWords } from '~components/auth/ErrorWords'
import { useMe } from '~components/auth/use-me'
import { checksumAddress } from '~domain/transfers/destinations'
import { describeHolder, type Counterparty } from '~domain/travel-rule/details'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import {
  createIdempotencyKeys,
  sendWithIdempotencyKey,
} from '~lib/api/idempotency'
import { writePolicy } from '~lib/api/query-policy'
import { stepUpStore } from '~lib/auth/step-up-store'
import { useStepUpForm } from '~lib/auth/use-step-up-form'
import { stepUpScopeFor } from '~lib/auth/with-step-up'

import { DestinationDetailsFields } from './DestinationDetailsFields'
import { destinationFormSchema, EMPTY_DETAILS } from './transfer-form'
import {
  bodyOf,
  destinationsQueryOptions,
  type ApiDestination,
} from './transfer-queries'

const ROUTE = '/api/v1/destinations'
const scope = stepUpScopeFor(ROUTE, 'post')

const whenFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/** The line of one address. On a phone what can be done stands below it. */
const ROW =
  'flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-4 first:border-t-0 sm:px-6'

function waitingTime(hours: number): string {
  if (hours === 0) return 'A new address can be used at once.'
  const span = hours === 1 ? 'an hour' : `${hours} hours`
  return `A new address can be used ${span} after you add it. That gives you time to notice one you did not add.`
}

/** The place of one address until it is there, as high as it will be. */
function DestinationPlaceholder() {
  return (
    <li className={ROW}>
      <span className="flex flex-col gap-1">
        <Skeleton className="h-5 w-28" />
        <Skeleton className="h-4 w-72 max-w-full" />
        <Skeleton className="h-4 w-40" />
      </span>
      <Skeleton className="h-8 w-32" />
    </li>
  )
}

/** One address on the list, with a way to take it off. */
function DestinationRow({
  destination,
  onRemoved,
}: {
  destination: ApiDestination
  /** Called once the server has removed it, before the list reloads. */
  onRemoved: (destination: ApiDestination) => void
}) {
  const queryClient = useQueryClient()
  const [keys] = useState(() => createIdempotencyKeys<{ id: string }>())
  const remove = useMutation({
    ...writePolicy('removeDestination', destination.id),
    mutationFn: () =>
      sendWithIdempotencyKey(keys, { id: destination.id }, async (header) => {
        const { data } = await api.DELETE(
          '/api/v1/destinations/{destinationId}',
          {
            params: { path: { destinationId: destination.id }, header },
          }
        )
        return bodyOf(data)
      }),
    onSuccess: async () => {
      onRemoved(destination)
      await queryClient.invalidateQueries({
        queryKey: destinationsQueryOptions.queryKey,
      })
    },
  })

  return (
    <li className={ROW}>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-body-sm font-medium text-fg">
          {destination.label}
        </span>
        {/* The whole address, so a person can check every character */}
        <span className="font-mono text-caption [overflow-wrap:anywhere] text-fg-muted">
          {destination.address}
        </span>
        <span className="text-caption [overflow-wrap:anywhere] text-fg-muted">
          {destination.details
            ? describeHolder({
                ...destination.details,
                recipientName: destination.recipientName,
              })
            : 'Remove it and add it again to say who receives money there.'}
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-3">
        {destination.details === null ? (
          <Badge tone="warning" size="sm">
            Details needed
          </Badge>
        ) : destination.usable ? (
          <Badge tone="success" size="sm">
            Ready
          </Badge>
        ) : (
          <Badge tone="warning" size="sm">
            From {whenFormat.format(new Date(destination.usableAfter))}
          </Badge>
        )}
        <Button
          variant="ghost"
          size="sm"
          loading={remove.isPending}
          onClick={() => remove.mutate()}
          aria-label={`Remove ${destination.label}`}
        >
          Remove
        </Button>
      </span>
      {remove.isError && (
        <p role="alert" className="w-full text-caption text-danger-100">
          <ErrorWords error={remove.error} />
        </p>
      )}
    </li>
  )
}

/**
 * The form that adds an address, behind step-up. It sits behind the
 * same capability as a withdrawal, since an address is only of use for
 * one: a customer who may not withdraw sees the reason, and is not sent
 * into the prompt for a request the server would refuse.
 *
 * With `labelChoices`, the name is picked from that list instead of
 * typed. The demo does this: its people are shared by every visitor,
 * and a name one of them typed would be shown to the next. The name of
 * another person who receives is picked from `recipientChoices` there.
 */
function AddDestination({
  labelChoices,
  recipientChoices,
  providers,
}: {
  labelChoices: readonly string[] | null
  recipientChoices: readonly string[] | null
  providers: readonly Counterparty[] | null | undefined
}) {
  const queryClient = useQueryClient()
  const me = useMe()
  const [keys] = useState(() =>
    createIdempotencyKeys<z.output<typeof destinationFormSchema>>()
  )
  const [label, setLabel] = useState('')
  const [address, setAddress] = useState('')
  const [details, setDetails] = useState(EMPTY_DETAILS)
  const formRef = useRef<HTMLFormElement>(null)
  const focusAfter = useFocusAfter()
  const announce = useAnnounce()

  useSyncExternalStore(
    stepUpStore.subscribe,
    stepUpStore.getSnapshot,
    stepUpStore.getSnapshot
  )

  const form = useStepUpForm({
    schema: destinationFormSchema,
    scope,
    // The whole address, so that every character can be checked
    asksFor: (request) => ({
      request: { body: request },
      approval: {
        title: 'Add an address',
        facts: [
          { label: 'Name', value: request.label },
          { label: 'Address', value: checksumAddress(request.address) },
        ],
      },
    }),
    enforced: me.data?.stepUpEnforced ?? true,
    submit: (request) =>
      sendWithIdempotencyKey(keys, request, async (header) => {
        const { data } = await api.POST(ROUTE, {
          params: { header },
          body: request,
        })
        return bodyOf(data)
      }),
    onSuccess: async ({ destination }) => {
      setLabel('')
      setAddress('')
      setDetails(EMPTY_DETAILS)
      announce(`${destination.label} was added to your addresses.`)
      // Ready for another, from the first field
      focusAfter(() =>
        formRef.current?.querySelector<HTMLElement>('input, [role="combobox"]')
      )
      await queryClient.invalidateQueries({
        queryKey: destinationsQueryOptions.queryKey,
      })
    },
  })
  const busy = form.status === 'verifying' || form.status === 'submitting'

  return (
    <form
      ref={formRef}
      noValidate
      className="flex flex-col gap-4 border-t border-border p-4 sm:p-6"
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        void form.submit({ label, address, details }).then((added) => {
          if (added !== undefined) return
          // A field to fix, a refusal, or a closed prompt
          focusAfter(
            () =>
              firstInvalidField(formRef.current) ??
              formRef.current?.querySelector<HTMLElement>(
                'button[type="submit"]'
              )
          )
        })
      }}
    >
      <ActionGate action="withdraw">
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <Field
              label="Name"
              error={
                form.fieldErrors.label ? (
                  <span role="alert">{form.fieldErrors.label}</span>
                ) : undefined
              }
            >
              {labelChoices ? (
                <Select
                  value={label}
                  onValueChange={(value) => {
                    setLabel(value)
                    if (form.status === 'idle') form.reset()
                  }}
                  disabled={busy}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Choose a name" />
                  </SelectTrigger>
                  <SelectContent>
                    {labelChoices.map((choice) => (
                      <SelectItem key={choice} value={choice}>
                        {choice}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  value={label}
                  onChange={(event) => {
                    setLabel(event.target.value)
                    if (form.status === 'idle') form.reset()
                  }}
                  placeholder="My wallet"
                  maxLength={40}
                  disabled={busy}
                />
              )}
            </Field>
            <Field
              label="Address"
              error={
                form.fieldErrors.address ? (
                  <span role="alert">{form.fieldErrors.address}</span>
                ) : undefined
              }
            >
              <Input
                value={address}
                onChange={(event) => {
                  setAddress(event.target.value)
                  if (form.status === 'idle') form.reset()
                }}
                placeholder="0x..."
                spellCheck={false}
                autoComplete="off"
                className="font-mono"
                disabled={busy}
              />
            </Field>
          </div>
          <DestinationDetailsFields
            values={details}
            onChange={(values) => {
              setDetails(values)
              if (form.status === 'idle') form.reset()
            }}
            errors={form.fieldErrors}
            providers={providers}
            recipientChoices={recipientChoices}
            disabled={busy}
          />
          {form.formError && (
            <p role="alert" className="text-body-sm text-danger-100">
              <ErrorWords error={form.failure} />
            </p>
          )}
          <StepUpButton
            type="submit"
            variant="outline"
            className="self-start"
            verifying={form.status === 'verifying'}
            loading={form.status === 'submitting'}
          >
            Add address
          </StepUpButton>
        </div>
      </ActionGate>
    </form>
  )
}

/**
 * The addresses a customer can send ACUSD to, on the withdraw page.
 * Adding one asks for a code first. A new one waits out its cool-off
 * before money can go to it, and the list says until when.
 *
 * `labelChoices` makes the name of a new address a choice from a list
 * and `recipientChoices` the name of who receives there (see
 * AddDestination). Leave them out to let the customer type.
 *
 * The addresses do not come with the page: with them the API asks a vendor
 * who can receive, and a customer who sends to their bank should not wait for
 * that. The page says how many there are, so the card has its height.
 */
export function DestinationsCard({
  count = 1,
  coolOffHours = null,
  labelChoices = null,
  recipientChoices = null,
}: {
  /** How many addresses there are, until they are here. */
  count?: number
  /** How long a new one waits, as the page knows it. */
  coolOffHours?: number | null
  labelChoices?: readonly string[] | null
  recipientChoices?: readonly string[] | null
} = {}) {
  const destinations = useQuery(destinationsQueryOptions)
  const list = destinations.data?.destinations ?? []
  const waits = destinations.data?.coolOffHours ?? coolOffHours
  const headingId = useId()
  const focusAfter = useFocusAfter()
  const announce = useAnnounce()

  // The Remove button that had focus goes with its row: focus moves to
  // the heading of the list, and the removal is said out loud
  const onRemoved = (destination: ApiDestination) => {
    announce(`${destination.label} was removed from your addresses.`)
    focusAfter(() => document.getElementById(headingId))
  }

  return (
    <Card padding="none" className="overflow-hidden">
      <CardHeader className="px-4 py-4 sm:px-6">
        <CardTitle
          as="h2"
          id={headingId}
          tabIndex={-1}
          className="outline-none"
        >
          Your addresses
        </CardTitle>
        <CardDescription>
          Where you can send ACUSD. {waits === null ? null : waitingTime(waits)}
        </CardDescription>
      </CardHeader>
      <ContentState
        status={
          destinations.isPending
            ? 'loading'
            : destinations.isError
              ? 'error'
              : list.length === 0
                ? 'empty'
                : 'ready'
        }
        minHeight="6rem"
        loadingLabel="Loading your addresses"
        loading={
          count === 0 ? (
            // As high as the words that say there is none
            <div className="h-40" />
          ) : (
            <ul>
              {Array.from({ length: count }, (_, index) => (
                <DestinationPlaceholder key={index} />
              ))}
            </ul>
          )
        }
        error={{
          title: 'Your addresses did not load',
          description: errorMessage(
            destinations.error,
            'Nothing was changed. Try again in a moment.'
          ),
          onRetry: () => void destinations.refetch(),
        }}
        empty={{
          icon: <Wallet />,
          title: 'No addresses yet',
          description: 'Add one below to send ACUSD outside the platform.',
        }}
      >
        <ul className="flex flex-col">
          {list.map((destination) => (
            <DestinationRow
              key={destination.id}
              destination={destination}
              onRemoved={onRemoved}
            />
          ))}
        </ul>
      </ContentState>
      <AddDestination
        labelChoices={labelChoices}
        recipientChoices={recipientChoices}
        providers={destinations.data?.providers}
      />
    </Card>
  )
}
