'use client'

import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useId, useState } from 'react'
import { z } from 'zod'

import { StatusPill, type DataTableColumn } from '@acme/ui'
import { amountDisplayOf, formatListTime } from '~components/ops/format'
import { RowLink } from '~components/ops/list-parts'
import { Toolbar } from '~components/ops/Toolbar'
import {
  API_KEY_OVERLAPS,
  SECRET_OVERLAP_LABELS,
} from '~domain/integrations/api-keys'
import {
  WEBHOOK_DELIVERY_STATES,
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_OUTCOME_LABELS,
  type WebhookDeliveryState,
} from '~domain/integrations/webhooks'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { Fact, Facts, Section } from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { api } from '~lib/api/client'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  DELIVERY_STATE_PILLS,
  deliveriesQueryOptions,
  ENDPOINT_STATUS_PILLS,
  endpointQueryOptions,
  type DeliveriesQuery,
  type WebhookDeliverySummary,
  type WebhookEndpoint,
} from './integrations-query'
import { SecretOnce } from './SecretOnce'

const STATUS = '/api/ops/v1/webhooks/{endpointId}/status'
const ROTATE = '/api/ops/v1/webhooks/{endpointId}/rotate-secret'

const OVERLAPS = API_KEY_OVERLAPS.map((value) => ({
  value,
  label: SECRET_OVERLAP_LABELS[value],
}))

type EndpointRecord = WebhookEndpoint & { auditTrail: unknown }

function EndpointActions({
  endpoint,
  headingId,
  onSecret,
}: {
  endpoint: WebhookEndpoint
  headingId: string
  onSecret: (secret: string | null) => void
}) {
  const queryClient = useQueryClient()
  const detail = endpointQueryOptions(endpoint.id)
  const refetch = () =>
    queryClient.refetchQueries({ queryKey: detail.queryKey })
  const done = async (next: WebhookEndpoint) => {
    queryClient.setQueryData(
      detail.queryKey,
      (was: EndpointRecord | undefined) => (was ? { ...was, ...next } : was)
    )
    // The answer has no trail, and the page shows one
    await refetch()
  }
  const setStatus =
    (status: WebhookEndpoint['status']) =>
    async (
      body: { expectedVersion: number },
      header: Parameters<Parameters<typeof opsAction>[0]['send']>[1]
    ) => {
      const { data } = await api.POST(STATUS, {
        params: { path: { endpointId: endpoint.id }, header },
        body: { ...body, status },
      })
      if (!data) throw new Error('No answer')
      return data
    }

  return (
    <OpsActions
      record={endpoint}
      refetch={refetch}
      focusOnClose={headingId}
      permission="ops:integrations:manage"
      readOnlyMessage="Your role can look at endpoints but cannot change them."
      actions={[
        endpoint.status === 'active'
          ? opsAction({
              id: 'pause',
              label: 'Pause',
              description:
                'Nothing is sent to it while it is paused. Deliveries that wait go out once it is resumed.',
              variant: 'outline',
              gate: endpoint.actions.pause,
              operationId: 'setWebhookEndpointStatus',
              confirm: {
                title: 'Pause this endpoint?',
                description:
                  'Nothing is sent to it while it is paused. Deliveries that wait go out once it is resumed. Events from the pause are not sent later: its system reads them from the events list.',
                confirmLabel: 'Pause',
              },
              send: setStatus('paused'),
              onDone: done,
              success: 'Paused. Nothing is sent to it now.',
            })
          : opsAction({
              id: 'resume',
              label: 'Resume',
              description:
                'The deliveries that waited go out. What happened during the pause is not sent later.',
              gate: endpoint.actions.resume,
              operationId: 'setWebhookEndpointStatus',
              send: setStatus('active'),
              onDone: done,
              success: 'Resumed. The deliveries that waited go out now.',
            }),
        opsAction({
          id: 'rotateSecret',
          label: 'Rotate secret',
          description:
            'Gives it a new signing secret. For as long as you choose every webhook is signed with both, so the receiver can move over.',
          variant: 'outline',
          gate: endpoint.actions.rotateSecret,
          operationId: 'rotateWebhookSecret',
          confirm: {
            title: 'Give this endpoint a new signing secret?',
            description:
              'The new secret is shown once. During the overlap every webhook is signed with both, so the receiver can move over.',
            confirmLabel: 'Rotate',
            note: {
              label: 'The old secret',
              placeholder: 'Choose how long',
              options: OVERLAPS,
              missing: 'Choose how long the old secret keeps signing.',
            },
          },
          send: async ({ expectedVersion, note }, header) => {
            const { data } = await api.POST(ROTATE, {
              params: { path: { endpointId: endpoint.id }, header },
              body: { expectedVersion, overlap: note },
            })
            if (!data) throw new Error('No answer')
            return data
          },
          answerHoldsSecret: true,
          onDone: async (result) => {
            onSecret(result.secret)
            await done(result.endpoint)
          },
          success: 'The endpoint has a new signing secret, shown below once.',
        }),
      ]}
    />
  )
}

const ALL = 'all'
const STATE_OPTIONS = [
  { value: ALL, label: 'Any state' },
  ...WEBHOOK_DELIVERY_STATES.map((value) => ({
    value,
    label: DELIVERY_STATE_PILLS[value].label,
  })),
]

/** The filter of the deliveries, kept in the query string. */
export const deliveryFilters = defineUrlState({
  state: z.enum([ALL, ...WEBHOOK_DELIVERY_STATES]).default(ALL),
})

const lastTryOf = ({ lastAttempt }: WebhookDeliverySummary) =>
  lastAttempt &&
  `${WEBHOOK_OUTCOME_LABELS[lastAttempt.outcome]}${
    lastAttempt.statusCode ? ` (${lastAttempt.statusCode})` : ''
  }`

const deliveryColumns: DataTableColumn<WebhookDeliverySummary>[] = [
  {
    id: 'event',
    header: 'Event',
    width: '13rem',
    cell: (delivery) => WEBHOOK_EVENT_LABELS[delivery.event.type],
  },
  {
    // Which transfer it tells of: on a shared demo the list holds other
    // visitors' deliveries too, and the event alone does not say
    id: 'amount',
    header: 'Amount',
    width: '9rem',
    unit: 'ACUSD',
    amount: ({ event }) => ({
      value: event.amount,
      ...amountDisplayOf(event.currency),
    }),
  },
  {
    id: 'state',
    header: 'State',
    width: '8rem',
    onSmall: 'aside',
    cell: (delivery) => (
      <StatusPill quiet {...DELIVERY_STATE_PILLS[delivery.state]} />
    ),
  },
  {
    id: 'last',
    header: 'Last try',
    grow: true,
    hideOnSmall: true,
    cell: lastTryOf,
  },
  {
    id: 'tries',
    header: 'Tries',
    numeric: true,
    width: '5.5rem',
    cell: (delivery) => `${delivery.tries} of ${delivery.maxTries}`,
  },
  {
    id: 'created',
    header: 'Made',
    numeric: true,
    width: '8.5rem',
    onSmall: 'line',
    cell: (delivery) => formatListTime(delivery.createdAt),
  },
]

function DeliveriesList({ endpointId }: { endpointId: string }) {
  const filters = useUrlState(deliveryFilters)
  const query: DeliveriesQuery = {
    ...(filters.values.state !== ALL
      ? { state: filters.values.state as WebhookDeliveryState }
      : {}),
    ...(filters.cursor ? { cursor: filters.cursor } : {}),
  }
  const deliveries = useQuery({
    ...deliveriesQueryOptions(endpointId, query),
    placeholderData: keepPreviousData,
  })
  return (
    <>
      <Toolbar>
        <FilterBar
          state={filters}
          label="Filter deliveries"
          selects={[{ key: 'state', label: 'State', options: STATE_OPTIONS }]}
        />
      </Toolbar>
      <RecordTable
        what="deliveries"
        query={deliveries}
        rows={deliveries.data?.deliveries}
        state={filters}
        columns={deliveryColumns}
        rowKey={(delivery) => delivery.id}
        rowHref={(delivery) => `/ops/integrations/deliveries/${delivery.id}`}
        linkAs={RowLink}
        caption="Deliveries, newest first"
        empty={
          filters.filtered
            ? {
                title: 'No delivery matches this filter',
                description: 'Clear the filter to see every delivery.',
              }
            : {
                title: 'Nothing was sent here yet',
                description:
                  'A delivery is made when a transfer settles, fails or is returned.',
              }
        }
      />
    </>
  )
}

function EndpointView({ endpoint }: { endpoint: EndpointRecord }) {
  const headingId = useId()
  const [secret, setSecret] = useState<string | null | undefined>(undefined)
  const trail = endpoint.auditTrail as Parameters<typeof AuditTrail>[0]['trail']

  return (
    <>
      <RecordHeader
        title={`Webhooks to ${new URL(endpoint.url).host}`}
        status={<StatusPill {...ENDPOINT_STATUS_PILLS[endpoint.status]} />}
      >
        {endpoint.status === 'active'
          ? 'It is told as soon as one of its events happens.'
          : 'Nothing is sent to it while it is paused.'}
      </RecordHeader>
      <RecordLayout
        aside={
          <Section title="Endpoint">
            <Facts>
              <Fact label="URL">{endpoint.url}</Fact>
              <Fact label="Told when">
                {endpoint.eventTypes.map((type) => (
                  <span key={type} className="block">
                    {WEBHOOK_EVENT_LABELS[type]}
                  </span>
                ))}
              </Fact>
              <Fact label="Added by">
                {endpoint.createdBy.name ?? endpoint.createdBy.id}
              </Fact>
              <Fact label="Added" at={endpoint.createdAt} />
              <Fact
                label="Old secret until"
                at={endpoint.previousSecretUntil}
              />
            </Facts>
          </Section>
        }
      >
        <ActionsSection title="What to do" headingId={headingId}>
          <EndpointActions
            endpoint={endpoint}
            headingId={headingId}
            onSecret={setSecret}
          />
          {secret !== undefined && (
            <SecretOnce label="Signing secret" secret={secret} />
          )}
        </ActionsSection>
      </RecordLayout>
      {/* A list with a filter needs the whole width */}
      <Section title="Deliveries" flush>
        <DeliveriesList endpointId={endpoint.id} />
      </Section>
      <AuditTrail trail={trail} />
    </>
  )
}

/** One webhook endpoint, its actions and its deliveries. */
export function WebhookEndpointDetail({ endpointId }: { endpointId: string }) {
  const query = useQuery(endpointQueryOptions(endpointId))
  return (
    <RecordPage
      query={query}
      noun="endpoint"
      back={{ href: '/ops/integrations', label: 'All integrations' }}
    >
      {(endpoint) => <EndpointView endpoint={endpoint} />}
    </RecordPage>
  )
}
