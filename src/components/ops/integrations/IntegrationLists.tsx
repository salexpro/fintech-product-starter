'use client'

import { useQuery } from '@tanstack/react-query'

import { DataTable, StatusPill, type DataTableColumn } from '@acme/ui'
import { formatTime, RowLink } from '~components/ops/orders/record-parts'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  apiKeysQueryOptions,
  ENDPOINT_STATUS_PILLS,
  endpointsQueryOptions,
  KEY_STATE_PILLS,
  type ApiKey,
  type WebhookEndpoint,
} from './integrations-query'
import { Code } from '~components/ops/Code'

const keyColumns: DataTableColumn<ApiKey>[] = [
  { id: 'name', header: 'Name', cell: (key) => key.name },
  {
    id: 'prefix',
    header: 'Prefix',
    cell: (key) => <code>{key.prefix}</code>,
  },
  {
    id: 'state',
    header: 'State',
    cell: (key) => <StatusPill {...KEY_STATE_PILLS[key.state]} />,
  },
  {
    id: 'used',
    header: 'Last used',
    hideOnSmall: true,
    cell: (key) => (key.lastUsedAt ? formatTime(key.lastUsedAt) : 'Never'),
  },
  {
    id: 'expires',
    header: 'Expires',
    hideOnSmall: true,
    cell: (key) => (key.expiresAt ? formatTime(key.expiresAt) : 'Never'),
  },
]

/**
 * The keys, newest first. Each row opens the key. The newest 25 only:
 * this page holds two lists, and a list keeps its page in the URL's one
 * `cursor`, so neither has a pager (docs/ops.md).
 */
export function ApiKeysList() {
  const keys = useQuery(apiKeysQueryOptions())
  return (
    <>
      <DataTable
        columns={keyColumns}
        rows={keys.data?.keys}
        rowKey={(key) => key.id}
        rowHref={(key) => `/ops/integrations/keys/${key.id}`}
        linkAs={RowLink}
        caption="API keys, newest first"
        loading={keys.isPending}
        error={
          showsLoadError(keys)
            ? {
                title: 'The keys did not load',
                description: errorMessage(keys.error, 'Try again in a moment.'),
                onRetry: () => void keys.refetch(),
              }
            : null
        }
        empty={{
          title: 'No API keys yet',
          description: 'A key lets another system read the partner API.',
        }}
      />
      {keys.data?.nextCursor && (
        <p className="px-4 pb-4 text-body-sm text-fg-muted sm:px-6">
          The newest 25 keys are shown. An older one is linked from its rows in
          the audit log.
        </p>
      )}
    </>
  )
}

const endpointColumns: DataTableColumn<WebhookEndpoint>[] = [
  {
    id: 'url',
    header: 'URL',
    cell: (endpoint) => <Code>{endpoint.url}</Code>,
  },
  {
    id: 'status',
    header: 'Status',
    cell: (endpoint) => (
      <StatusPill {...ENDPOINT_STATUS_PILLS[endpoint.status]} />
    ),
  },
  {
    id: 'waiting',
    header: 'Waiting',
    numeric: true,
    cell: (endpoint) => endpoint.deliveries.waiting,
  },
  {
    id: 'failed',
    header: 'Failed',
    numeric: true,
    cell: (endpoint) => endpoint.deliveries.failed,
  },
]

/** The endpoints, newest first. Each row opens the endpoint. */
export function WebhookEndpointsList() {
  const endpoints = useQuery(endpointsQueryOptions())
  return (
    <>
      <DataTable
        columns={endpointColumns}
        rows={endpoints.data?.endpoints}
        rowKey={(endpoint) => endpoint.id}
        rowHref={(endpoint) => `/ops/integrations/webhooks/${endpoint.id}`}
        linkAs={RowLink}
        caption="Webhook endpoints, newest first"
        loading={endpoints.isPending}
        error={
          showsLoadError(endpoints)
            ? {
                title: 'The endpoints did not load',
                description: errorMessage(
                  endpoints.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void endpoints.refetch(),
              }
            : null
        }
        empty={{
          title: 'No webhook endpoints yet',
          description:
            'An endpoint is told when a transfer settles, fails or is returned.',
        }}
      />
      {endpoints.data?.nextCursor && (
        <p className="px-4 pb-4 text-body-sm text-fg-muted sm:px-6">
          The newest 25 endpoints are shown. An older one is linked from its
          rows in the audit log.
        </p>
      )}
    </>
  )
}
