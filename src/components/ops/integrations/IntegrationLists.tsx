'use client'

import { useQuery } from '@tanstack/react-query'

import { DataTable, StatusPill, type DataTableColumn } from '@acme/ui'
import { formatListTime } from '~components/ops/format'
import { RowLink } from '~components/ops/list-parts'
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

const keyColumns: DataTableColumn<ApiKey>[] = [
  { id: 'name', header: 'Name', grow: true, cell: (key) => key.name },
  {
    id: 'prefix',
    header: 'Prefix',
    width: '10rem',
    onSmall: 'line',
    cell: (key) => <code>{key.prefix}</code>,
  },
  {
    id: 'state',
    header: 'State',
    width: '8rem',
    onSmall: 'aside',
    cell: (key) => <StatusPill quiet {...KEY_STATE_PILLS[key.state]} />,
  },
  {
    id: 'used',
    header: 'Last used',
    numeric: true,
    width: '9rem',
    hideOnSmall: true,
    cell: ({ lastUsedAt }) =>
      lastUsedAt ? formatListTime(lastUsedAt) : 'Not used yet',
  },
  {
    id: 'expires',
    header: 'Expires',
    numeric: true,
    width: '9rem',
    hideOnSmall: true,
    cell: ({ expiresAt }) => (expiresAt ? formatListTime(expiresAt) : 'Never'),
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
        <p className="border-t border-border px-4 py-3 text-body-sm text-fg-muted">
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
    grow: true,
    cell: (endpoint) => <span title={endpoint.url}>{endpoint.url}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    width: '8rem',
    onSmall: 'aside',
    cell: (endpoint) => (
      <StatusPill quiet {...ENDPOINT_STATUS_PILLS[endpoint.status]} />
    ),
  },
  {
    id: 'waiting',
    header: 'Waiting',
    numeric: true,
    width: '7rem',
    cell: ({ deliveries }) => deliveries.waiting,
  },
  {
    id: 'failed',
    header: 'Failed',
    numeric: true,
    width: '7rem',
    cell: ({ deliveries }) => deliveries.failed,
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
        <p className="border-t border-border px-4 py-3 text-body-sm text-fg-muted">
          The newest 25 endpoints are shown. An older one is linked from its
          rows in the audit log.
        </p>
      )}
    </>
  )
}
