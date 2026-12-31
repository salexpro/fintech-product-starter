'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'next/navigation'
import { useRef, useState, type FormEvent } from 'react'

import {
  AmountDisplay,
  AmountInput,
  Card,
  Field,
  InfoList,
  InfoRow,
  RadioCard,
  RadioCardGroup,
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
import { ErrorWords } from '~components/auth/ErrorWords'
import { useCapability } from '~components/auth/use-capabilities'
import {
  balancesQueryKey,
  balancesQueryOptions,
} from '~components/balances/balances-query'
import { useDemoCaps } from '~components/demo/demo-caps'
import {
  checkDemoOrder,
  DEMO_MAX_ORDER_QUANTITY,
  DEMO_ORDER_HINT,
} from '~domain/demo/limits'
import {
  PRICE_SCALE,
  SHARE_SCALE,
  type InstrumentSymbol,
} from '~domain/money/assets'
import { atMost } from '~domain/money/decimal'
import {
  orderButtonState,
  orderButtonView,
  type OrderField,
} from '~domain/orders/button'
import { MARKET_BUFFER_BPS } from '~domain/orders/limits'
import {
  ORDER_ERROR_CODES,
  ORDER_SIDES,
  type OrderSide,
  type OrderType,
} from '~domain/orders/order'
import { api } from '~lib/api/client'
import { isApiError } from '~lib/api/errors'
import { createIdempotencyKeys } from '~lib/api/idempotency'
import { showsLoadError } from '~lib/api/polling'
import { writePolicy } from '~lib/api/query-policy'
import { useSubmitGuard } from '~lib/api/submit-guard'
import { sendWrite } from '~lib/api/write'

import { OrderButton } from './OrderButton'
import { pasteRefusalMessage } from './paste-refusal'
import { Price } from './Price'
import {
  orderEstimate,
  orderFacts,
  orderRequestOf,
  readDecimal,
  type OrderFormValues,
} from './order-facts'
import { ORDERS_LIST_KEY, quoteQueryOptions } from './queries'

type PlaceOrderBody = ReturnType<typeof orderRequestOf>

/**
 * The refusals that mean the balance changed since the form loaded it.
 * The balances are loaded again, so the button follows what the ledger
 * says instead of offering the same refused order once more.
 */
const BALANCE_CHANGED: ReadonlySet<string> = new Set([
  ORDER_ERROR_CODES.insufficient_funds,
  ORDER_ERROR_CODES.insufficient_shares,
])

const isShort = (error: unknown) =>
  isApiError(error) && BALANCE_CHANGED.has(error.code)

/**
 * What the server says is wrong with each field. A refusal for lack of
 * dollars or shares is about how many were asked for, so it is said under
 * that field and nowhere else.
 */
const fieldErrorsOf = (error: unknown): Readonly<Record<string, string>> => {
  if (!isApiError(error)) return {}
  return isShort(error) ? { quantity: error.message } : error.fieldErrors
}

/** The buffer of a market buy, in whole percent, for the copy. */
const BUFFER_PERCENT = (MARKET_BUFFER_BPS / 100n).toString()

const EMPTY: OrderFormValues = {
  side: 'buy',
  type: 'market',
  quantity: '',
  limitPrice: '',
}

const dollars = (value: string) => (
  <AmountDisplay value={value} symbol="$" minDecimals={2} maxDecimals={2} />
)

/**
 * The form that buys or sells one instrument.
 *
 * - The button's label, whether it can be pressed and what is wrong with
 *   a field all come from orderButtonState, worked out from what has
 *   loaded and what was typed. It can be pressed whatever was typed: a
 *   press says what is wrong under the field, once, whether this form
 *   found it or the server did. It sits inside ActionGate, which disables
 *   it for an account that may not trade.
 * - Each request is sent under the idempotency key of its content, so
 *   pressing again after a lost answer is the same request, and an
 *   edited order is a new one.
 * - Nothing is shown as done here. Once the server has the order, the
 *   page of that order takes over and shows it as open until a fill.
 */
export function OrderForm({ symbol }: { symbol: InstrumentSymbol }) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const quote = useQuery(quoteQueryOptions(symbol))
  const balances = useQuery(balancesQueryOptions)
  const trade = useCapability('trade')
  const demoCaps = useDemoCaps()
  const [values, setValues] = useState<OrderFormValues>(EMPTY)
  // Why the last paste into a field was refused, until the next change
  const [refused, setRefused] = useState<{
    field: OrderField
    message: string
  } | null>(null)
  // A press found something wrong. Said until the next change
  const [pressed, setPressed] = useState(false)
  const announce = useAnnounce()
  const form = useRef<HTMLFormElement>(null)
  const focusAfter = useFocusAfter()
  const [keys] = useState(() => createIdempotencyKeys<PlaceOrderBody>())
  // Two clicks in one frame send one order (X10)
  const { guard, inFlight } = useSubmitGuard()

  const place = useMutation({
    ...writePolicy('placeOrder'),
    mutationFn: (body: PlaceOrderBody) =>
      sendWrite({
        keys,
        request: body,
        send: async (header) => {
          const { data } = await api.POST('/api/v1/orders', {
            params: { header },
            body,
          })
          // The client throws for every failure, so a body is always there
          if (!data) throw new Error('The order response had no body')
          return data
        },
      }),
    onSuccess: ({ order }) => {
      // The dollars or shares are locked now: show what the ledger says.
      // In the background, so the page of the order opens at once.
      void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
      void queryClient.invalidateQueries({ queryKey: ORDERS_LIST_KEY })
      router.push(`/app/orders/${order.id}`)
    },
    onError: (error) => {
      if (isShort(error)) {
        void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
      }
      // A field the server refused takes focus, and reads its error
      if (Object.keys(fieldErrorsOf(error)).length > 0) {
        focusAfter(() => firstInvalidField(form.current))
      }
    },
  })

  const quotePrice = quote.data
    ? readDecimal(quote.data.price, PRICE_SCALE)
    : null
  // A load that failed with nothing to show is not a wait
  const failed = [quote, balances].filter(showsLoadError)
  const facts = orderFacts(values, {
    symbol,
    quotePrice,
    balances: balances.data?.balances ?? null,
    mayTrade: trade.allowed ? true : trade.pending ? null : false,
    loadFailed: failed.length > 0,
    // Still busy after success, while the page of the order opens
    submitting: inFlight || place.isPending || place.isSuccess,
  })
  // In the demo the hint names the demo's cap, so a refusal names the same
  // one, before any other word on the order's size or its cost
  const cap =
    demoCaps && facts.quantity !== null ? checkDemoOrder(facts.quantity) : null
  const view = orderButtonView(orderButtonState(facts), {
    side: values.side,
    symbol,
    quantity: facts.quantity,
    needsPrice: values.type === 'limit' && !facts.limitPrice,
    ineligibleMessage: trade.message,
    overCap: cap && !cap.ok ? cap.message : null,
  })
  const estimate = orderEstimate(values, { symbol, quotePrice })
  const fieldErrors = fieldErrorsOf(place.error)
  const failure =
    place.isError && Object.keys(fieldErrors).length === 0 ? place.error : null

  const change = (patch: Partial<OrderFormValues>) => {
    if (place.isError) place.reset()
    setRefused(null)
    setPressed(false)
    setValues((current) => ({ ...current, ...patch }))
  }

  const refusePaste =
    (field: OrderField) => (reason: PasteRefusal, text: string) => {
      const message = pasteRefusalMessage(reason, text)
      setRefused({ field, message })
      announce(message)
    }
  const errorOf = (field: OrderField) => {
    const message =
      fieldErrors[field] ??
      (refused?.field === field ? refused.message : undefined) ??
      (pressed ? view.problems[field] : undefined)
    return message && <span role="alert">{message}</span>
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (view.disabled) return
    if (Object.keys(view.problems).length > 0) {
      setPressed(true)
      focusAfter(() => firstInvalidField(form.current))
      return
    }
    const body = orderRequestOf(symbol, values)
    // A failure shows through the mutation's own error state
    void guard(() => place.mutateAsync(body)).catch(() => {})
  }

  const held = balances.data?.balances.find(
    (balance) => balance.asset.code === symbol
  )
  const sellable = values.side === 'sell' ? held?.available : undefined
  // An asset the customer never held is not listed: they have none
  const cash =
    values.side === 'buy' && balances.data
      ? (balances.data.balances.find(({ asset }) => asset.code === 'USD')
          ?.available ?? '0.00')
      : undefined

  // What sits under the Buy and Sell tabs
  const panel = (
    <>
      <RadioCardGroup
        aria-label="Order type"
        value={values.type}
        onValueChange={(type) => change({ type: type as OrderType })}
        className="sm:grid-cols-2"
      >
        <RadioCard
          value="market"
          title="Market"
          description={`At the price of the moment, within ${BUFFER_PERCENT} percent of the quote.`}
        />
        <RadioCard
          value="limit"
          title="Limit"
          description="At your price or better. Open for one day."
        />
      </RadioCardGroup>

      <Field
        label="Shares"
        hint={
          cash || demoCaps ? (
            <>
              {cash && (
                <span className="block text-fg-muted">
                  Available{' '}
                  <AmountDisplay
                    value={cash}
                    currency="USD"
                    minDecimals={2}
                    maxDecimals={2}
                    className="text-fg"
                  />
                </span>
              )}
              {demoCaps && DEMO_ORDER_HINT}
            </>
          ) : undefined
        }
        error={errorOf('quantity')}
      >
        <AmountInput
          value={values.quantity}
          onValueChange={(quantity) => change({ quantity })}
          onPasteRefused={refusePaste('quantity')}
          currency={symbol}
          currencyKind="equity"
          maxDecimals={SHARE_SCALE}
          available={sellable}
          maxAmount={
            demoCaps && sellable
              ? atMost(sellable, SHARE_SCALE, [DEMO_MAX_ORDER_QUANTITY])
              : undefined
          }
          availableLabel="You can sell"
        />
      </Field>

      {values.type === 'limit' && (
        <Field
          label="Limit price"
          hint={
            values.side === 'buy'
              ? 'The most you pay for one share.'
              : 'The least you take for one share.'
          }
          error={errorOf('limitPrice')}
        >
          <AmountInput
            value={values.limitPrice}
            onValueChange={(limitPrice) => change({ limitPrice })}
            onPasteRefused={refusePaste('limitPrice')}
            currency="USD"
            currencySymbol="$"
            maxDecimals={PRICE_SCALE}
          />
        </Field>
      )}

      <InfoList>
        <InfoRow
          label={values.type === 'limit' ? 'Your price' : 'Price now'}
          numeric
          value={estimate.price ? <Price value={estimate.price} /> : 'None yet'}
        />
        <InfoRow
          label={
            values.side === 'buy' ? 'Estimated cost' : 'Estimated proceeds'
          }
          numeric
          value={estimate.amount ? dollars(estimate.amount) : 'None yet'}
        />
        {values.side === 'buy' && (
          <InfoRow
            label="Set aside until it ends"
            numeric
            emphasis
            value={estimate.setAside ? dollars(estimate.setAside) : 'None yet'}
          />
        )}
      </InfoList>
      {values.side === 'buy' && values.type === 'market' && (
        <p className="text-body-sm text-fg-muted">
          A market buy sets aside {BUFFER_PERCENT} percent more than the quote,
          in case the price moves before it fills. What it does not use comes
          back when the order ends.
        </p>
      )}

      <ActionGate action="trade" hint="none">
        <OrderButton
          view={view}
          isReasonAbove={trade.reason === 'ACCOUNT_RESTRICTED'}
          onRetry={() => failed.forEach((query) => void query.refetch())}
        />
      </ActionGate>
      {failure && (
        <p role="alert" className="text-body-sm text-danger-100">
          <ErrorWords error={failure} />
        </p>
      )}
    </>
  )

  return (
    <Card padding="none" className="gap-4 p-4 sm:p-6">
      <form
        ref={form}
        noValidate
        onSubmit={submit}
        className="flex flex-col gap-6"
      >
        <Tabs
          value={values.side}
          onValueChange={(side) => change({ side: side as OrderSide })}
        >
          <TabsList aria-label="Buy or sell" className="w-full">
            <TabsTrigger value="buy" className="flex-1">
              Buy
            </TabsTrigger>
            <TabsTrigger value="sell" className="flex-1">
              Sell
            </TabsTrigger>
          </TabsList>
          {/* One panel per side, so each tab points at its own. Only the
              active one renders the form. */}
          {ORDER_SIDES.map((side) => (
            <TabsContent
              key={side}
              value={side}
              className="mt-6 flex flex-col gap-6"
            >
              {panel}
            </TabsContent>
          ))}
        </Tabs>
      </form>
    </Card>
  )
}
