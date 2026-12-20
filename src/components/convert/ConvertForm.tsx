'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useRef, useState, type FormEvent } from 'react'

import {
  AmountDisplay,
  AmountInput,
  Button,
  Card,
  Field,
  InfoList,
  InfoRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  firstInvalidField,
  useAnnounce,
  useFocusAfter,
  type PasteRefusal,
} from '@acme/ui'
import { ActionGate } from '~components/auth/ActionGate'
import { useCapability } from '~components/auth/use-capabilities'
import {
  balancesQueryKey,
  balancesQueryOptions,
} from '~components/balances/balances-query'
import {
  CONVERSION_DIRECTIONS,
  CONVERSION_ERROR_CODES,
  conversionButtonState,
  conversionButtonView,
  type ConversionDirection,
} from '~domain/conversions/conversion'
import { useDemoCaps } from '~components/demo/demo-caps'
import {
  checkDemoConversion,
  demoCapped,
  DEMO_CONVERSION_HINT,
} from '~domain/demo/limits'
import { ASSETS } from '~domain/money/assets'
import { api } from '~lib/api/client'
import { errorMessage, isApiError } from '~lib/api/errors'
import { createIdempotencyKeys } from '~lib/api/idempotency'
import { showsLoadError } from '~lib/api/polling'
import { writePolicy } from '~lib/api/query-policy'
import { useSubmitGuard } from '~lib/api/submit-guard'
import { sendWrite } from '~lib/api/write'

import { pasteRefusalMessage } from '~components/trade/paste-refusal'

import {
  availableText,
  conversionFacts,
  conversionRequestOf,
  readCents,
  type ConvertFormValues,
} from './conversion-facts'
import { recentConversionsQueryKey } from './queries'
import type { ApiConversion } from './types'

type ConversionBody = ReturnType<typeof conversionRequestOf>

/**
 * The form that converts between dollars and ACUSD, one to one.
 *
 * Its button takes its label, its state and its reason from
 * conversionButtonState, inside the gate for converting. Each request
 * goes out under the key of its content. Nothing is shown as done here:
 * the conversion the server made is handed to `onCreated`, and its own
 * card shows it as in progress until the chain confirms it.
 */
export function ConvertForm({
  onCreated,
}: {
  onCreated: (conversion: ApiConversion) => void
}) {
  const queryClient = useQueryClient()
  const balances = useQuery(balancesQueryOptions)
  const convert = useCapability('convert')
  const [values, setValues] = useState<ConvertFormValues>({
    direction: 'mint',
    amount: '',
  })
  const [keys] = useState(() => createIdempotencyKeys<ConversionBody>())
  // Two clicks in one frame send one conversion (X10)
  const { guard, inFlight } = useSubmitGuard()
  const reasonId = useId()
  // Why the last paste was refused, until the next change
  const [refused, setRefused] = useState<string | null>(null)
  const announce = useAnnounce()
  const demoCaps = useDemoCaps()
  const form = useRef<HTMLFormElement>(null)
  const focusAfter = useFocusAfter()

  const create = useMutation({
    ...writePolicy('createConversion'),
    mutationFn: (body: ConversionBody) =>
      sendWrite({
        keys,
        request: body,
        send: async (header) => {
          const { data } = await api.POST('/api/v1/conversions', {
            params: { header },
            body,
          })
          // The client throws for every failure, so a body is always there
          if (!data) throw new Error('The conversion response had no body')
          return data
        },
      }),
    onSuccess: ({ conversion }) => {
      void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
      void queryClient.invalidateQueries({
        queryKey: recentConversionsQueryKey,
      })
      setValues((current) => ({ ...current, amount: '' }))
      onCreated(conversion)
    },
    onError: (error) => {
      // The balance changed since the form loaded it: load it again, so
      // the button follows the ledger instead of offering the same request
      if (
        isApiError(error) &&
        error.code === CONVERSION_ERROR_CODES.insufficient_funds
      ) {
        void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
      }
      // A field the server refused takes focus, and reads its error
      if (isApiError(error) && Object.keys(error.fieldErrors).length > 0) {
        focusAfter(() => firstInvalidField(form.current))
      }
    },
  })

  const rows = balances.data?.balances ?? null
  const cents = readCents(values.amount)
  const usual = conversionButtonView(
    conversionButtonState(
      conversionFacts(values, {
        balances: rows,
        mayConvert: convert.allowed ? true : convert.pending ? null : false,
        // A load that failed with nothing to show is not a wait
        loadFailed: showsLoadError(balances),
        submitting: inFlight || create.isPending,
      })
    ),
    { direction: values.direction, ineligibleMessage: convert.message }
  )
  // In the demo the hint names the demo's cap, so the button names the
  // same one, never the product's larger limit beside it
  const view = demoCapped(
    usual,
    demoCaps && cents !== null ? checkDemoConversion(cents) : { ok: true },
    ['above_maximum', 'insufficient_funds', 'ready']
  )
  const fieldErrors = isApiError(create.error) ? create.error.fieldErrors : {}
  const formError =
    create.isError && Object.keys(fieldErrors).length === 0
      ? errorMessage(create.error)
      : null
  const mint = values.direction === 'mint'

  const change = (patch: Partial<ConvertFormValues>) => {
    if (create.isError) create.reset()
    setRefused(null)
    setValues((current) => ({ ...current, ...patch }))
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (view.disabled) return
    const body = conversionRequestOf(values)
    // A failure shows through the mutation's own error state
    void guard(() => create.mutateAsync(body)).catch(() => {})
  }

  // What sits under the two direction tabs
  const panel = (
    <>
      <Field
        label="Amount"
        hint={`One dollar is one ACUSD. Whole cents only.${
          demoCaps ? ` ${DEMO_CONVERSION_HINT}` : ''
        }`}
        error={fieldErrors.amount ?? refused ?? undefined}
      >
        <AmountInput
          value={values.amount}
          onValueChange={(amount) => change({ amount })}
          onPasteRefused={(reason: PasteRefusal, text: string) => {
            const message = pasteRefusalMessage(reason, text)
            setRefused(message)
            announce(message)
          }}
          currency={mint ? 'USD' : 'ACUSD'}
          currencySymbol={mint ? '$' : undefined}
          currencyKind={mint ? 'fiat' : 'stablecoin'}
          maxDecimals={ASSETS.USD.scale}
          available={availableText(values.direction, rows)}
        />
      </Field>

      <InfoList>
        <InfoRow
          label="You get"
          numeric
          emphasis
          value={
            cents !== null && cents > 0n ? (
              <AmountDisplay
                value={values.amount.replace(/\.$/, '')}
                currency={mint ? 'ACUSD' : undefined}
                symbol={mint ? undefined : '$'}
                minDecimals={2}
                maxDecimals={2}
              />
            ) : (
              'None yet'
            )
          }
        />
      </InfoList>
      <p className="text-body-sm text-fg-muted">
        {mint
          ? 'The ACUSD shows as pending once the issuer accepts it, and as available once the chain confirms it.'
          : 'Your ACUSD stays locked until the chain confirms the burn. Then the dollars are available.'}
      </p>

      <ActionGate action="convert" hint="none">
        <div className="flex flex-col gap-2" data-state={view.state}>
          <Button
            type="submit"
            size="lg"
            fullWidth
            disabled={view.disabled}
            loading={view.state === 'submitting'}
            aria-describedby={view.reason ? reasonId : undefined}
          >
            {view.label}
          </Button>
          {view.reason && (
            <p
              id={reasonId}
              aria-live="polite"
              className="text-center text-body-sm text-fg-muted"
            >
              {view.reason}
            </p>
          )}
          {view.state === 'load_failed' && (
            <Button
              type="button"
              variant="outline"
              onClick={() => void balances.refetch()}
            >
              Try again
            </Button>
          )}
        </div>
      </ActionGate>
      {formError && (
        <p role="alert" className="text-body-sm text-danger-100">
          {formError}
        </p>
      )}
    </>
  )

  return (
    <Card>
      <form
        ref={form}
        noValidate
        onSubmit={submit}
        className="flex flex-col gap-5"
      >
        <Tabs
          value={values.direction}
          onValueChange={(direction) =>
            change({ direction: direction as ConversionDirection })
          }
        >
          <TabsList aria-label="What to convert" className="w-full">
            {/* Short, so the two fit side by side at 320 pixels */}
            <TabsTrigger value="mint" className="flex-1">
              To ACUSD
            </TabsTrigger>
            <TabsTrigger value="burn" className="flex-1">
              To dollars
            </TabsTrigger>
          </TabsList>
          {/* One panel per direction, so each tab points at its own. Only
              the active one renders the form. */}
          {CONVERSION_DIRECTIONS.map((direction) => (
            <TabsContent
              key={direction}
              value={direction}
              className="mt-5 flex flex-col gap-5"
            >
              {panel}
            </TabsContent>
          ))}
        </Tabs>
      </form>
    </Card>
  )
}
