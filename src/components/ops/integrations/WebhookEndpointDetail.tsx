'use client'

import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useId, useState } from 'react'
import { z } from 'zod'

import {
  AmountDisplay,
  DataTable,
  InfoList,
  InfoRow,
  StatusPill,
  Typography,
  type DataTableColumn,
} from '@acme/ui'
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
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import {
  amountDisplayOf,
  formatTime,
  Id,
  RowLink,
  Section,
} from '~components/ops/orders/record-parts'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  DELIVERY_STATE_PILLS,
  deliveriesQueryOptions,
  ENDPOINT_STATUS_PILLS,
  endpointListsKey,
  endpointQueryOptions,
  type DeliveriesQuery,
  type WebhookDeliverySummary,
  type WebhookEndpoint,
} from './integrations-query'
import { RecordShell } from './RecordShell'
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
    await queryClient.invalidateQueries({ queryKey: endpointListsKey })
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
              gate: endpoint.actions.resume,
              operationId: 'setWebhookEndpointStatus',
              send: setStatus('active'),
              onDone: done,
              success: 'Resumed. The deliveries that waited go out now.',
            }),
        opsAction({
          id: 'rotateSecret',
          label: 'Rotate secret',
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

const deliveryColumns: DataTableColumn<WebhookDeliverySummary>[] = [
  {
    id: 'event',
    header: 'Event',
    cell: (delivery) => WEBHOOK_EVENT_LABELS[delivery.event.type],
  },
  {
    // Which transfer it tells of: on a shared demo the list holds other
    // visitors' deliveries too, and the event alone does not say
    id: 'amount',
    header: 'Amount',
    numeric: true,
    cell: (delivery) => (
      <AmountDisplay
        value={delivery.event.amount}
        {...amountDisplayOf(delivery.event.currency)}
      />
    ),
  },
  {
    id: 'state',
    header: 'State',
    cell: (delivery) => (
      <StatusPill {...DELIVERY_STATE_PILLS[delivery.state]} />
    ),
  },
  {
    id: 'tries',
    header: 'Tries',
    numeric: true,
    cell: (delivery) => `${delivery.tries} of ${delivery.maxTries}`,
  },
  {
    id: 'last',
    header: 'Last try',
    hideOnSmall: true,
    cell: (delivery) =>
      delivery.lastAttempt
        ? `${WEBHOOK_OUTCOME_LABELS[delivery.lastAttempt.outcome]}${
            delivery.lastAttempt.statusCode
              ? ` (${delivery.lastAttempt.statusCode})`
              : ''
          }`
        : 'Not tried yet',
  },
  {
    id: 'created',
    header: 'Made',
    numeric: true,
    cell: (delivery) => formatTime(delivery.createdAt),
  },
]

function DeliveriesList({ endpointId }: { endpointId: string }) {
  const filters = useUrlState(deliveryFilters)
  const tableId = useId()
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
    <div className="flex flex-col gap-4">
      <FilterBar
        state={filters}
        label="Filter deliveries"
        selects={[{ key: 'state', label: 'State', options: STATE_OPTIONS }]}
      />
      <DataTable
        id={tableId}
        columns={deliveryColumns}
        rows={deliveries.data?.deliveries}
        rowKey={(delivery) => delivery.id}
        rowHref={(delivery) => `/ops/integrations/deliveries/${delivery.id}`}
        linkAs={RowLink}
        caption="Deliveries, newest first"
        loading={deliveries.isPending}
        error={
          showsLoadError(deliveries)
            ? {
                title: 'The deliveries did not load',
                description: errorMessage(
                  deliveries.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void deliveries.refetch(),
              }
            : null
        }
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
      <CursorPager
        state={filters}
        nextCursor={deliveries.data?.nextCursor}
        loading={deliveries.isPending || deliveries.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of deliveries"
      />
    </div>
  )
}

function EndpointView({ endpoint }: { endpoint: EndpointRecord }) {
  const headingId = useId()
  const [secret, setSecret] = useState<string | null | undefined>(undefined)
  const trail = endpoint.auditTrail as Parameters<typeof AuditTrail>[0]['trail']

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Typography variant="h2" as="h1" className="[overflow-wrap:anywhere]">
          {new URL(endpoint.url).host}
        </Typography>
        <StatusPill {...ENDPOINT_STATUS_PILLS[endpoint.status]} />
      </div>

      <Section title="The endpoint">
        <InfoList>
          <InfoRow label="URL" value={<Id>{endpoint.url}</Id>} />
          <InfoRow
            label="Events"
            value={endpoint.eventTypes
              .map((type) => WEBHOOK_EVENT_LABELS[type])
              .join(', ')}
          />
          <InfoRow
            label="Added by"
            value={endpoint.createdBy.name ?? endpoint.createdBy.id}
          />
          <InfoRow label="Added" value={formatTime(endpoint.createdAt)} />
          {endpoint.previousSecretUntil && (
            <InfoRow
              label="Old secret signs until"
              value={formatTime(endpoint.previousSecretUntil)}
            />
          )}
        </InfoList>
      </Section>

      <ActionsSection title="Pause, resume or rotate" headingId={headingId}>
        <div className="flex flex-col gap-4">
          <EndpointActions
            endpoint={endpoint}
            headingId={headingId}
            onSecret={setSecret}
          />
          {secret !== undefined && (
            <SecretOnce label="Signing secret" secret={secret} />
          )}
        </div>
      </ActionsSection>

      <Section title="Deliveries">
        <DeliveriesList endpointId={endpoint.id} />
      </Section>

      <AuditTrail trail={trail} />
    </div>
  )
}

/** One webhook endpoint, its actions and its deliveries. */
export function WebhookEndpointDetail({ endpointId }: { endpointId: string }) {
  const query = useQuery(endpointQueryOptions(endpointId))
  return (
    <RecordShell
      query={query}
      noun="endpoint"
      back={{ href: '/ops/integrations', label: 'All integrations' }}
    >
      {(endpoint) => <EndpointView endpoint={endpoint} />}
    </RecordShell>
  )
}
