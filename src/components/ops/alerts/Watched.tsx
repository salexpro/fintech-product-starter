'use client'

import { useQuery } from '@tanstack/react-query'

import {
  Card,
  ContentState,
  DataTable,
  InfoList,
  InfoRow,
  Skeleton,
  StatusPill,
  type DataTableColumn,
} from '@acme/ui'
import { durationInWords } from '~domain/shared/time-words'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  ALERTS_REFETCH_MS,
  alertWatchQueryOptions,
  WATCHED_PILLS,
  type AlertWatch,
} from './alerts-query'
import { NotLoadedAgain } from './NotLoadedAgain'

type WatchedRow = AlertWatch['watched'][number]

const columns: DataTableColumn<WatchedRow>[] = [
  {
    id: 'name',
    header: 'What',
    cell: (row) => <span className="font-medium">{row.name}</span>,
  },
  {
    id: 'status',
    header: 'Status',
    cell: (row) => <StatusPill {...WATCHED_PILLS[row.status]} />,
  },
  { id: 'now', header: 'Now', cell: (row) => row.now },
  {
    id: 'toldWhen',
    header: 'Somebody is told when',
    hideOnSmall: true,
    cell: (row) => <span className="text-fg-muted">{row.toldWhen}</span>,
  },
]

const channelInWords = ({ channel }: AlertWatch, isDemo: boolean) => {
  if (isDemo) return 'Nowhere in the demo. This page shows what would be sent.'
  return channel.adapter === 'mock'
    ? 'Nowhere. ALERTS_PROVIDER is mock, so nobody is told.'
    : 'A chat, by its incoming webhook'
}

function outsideInWords(
  { outside }: AlertWatch,
  isDemo: boolean,
  ago: (iso: string) => string
): string {
  if (outside.isSet) {
    const called = outside.calledAt
      ? `It was called ${ago(outside.calledAt)}.`
      : 'It has not been called yet.'
    return `A service outside tells somebody. ${called}`
  }
  return isDemo
    ? 'Nobody in this demo. A product has a service outside that expects a call after every scheduled run.'
    : 'Nobody notices. HEARTBEAT_URL is not set.'
}

/** Whether messages get out, and who notices when the app falls silent. */
function Reach({
  watch,
  at,
  isDemo,
}: {
  watch: AlertWatch
  at: number
  isDemo: boolean
}) {
  const ago = (iso: string) =>
    `${durationInWords(at - new Date(iso).getTime())} ago`
  const { checkedAt, channel } = watch
  return (
    <div className="flex flex-col gap-4">
      {channel.waitingSince && (
        <p
          role="alert"
          className="rounded-control border border-danger-100 bg-danger-10 px-4 py-3 text-body-sm text-danger-100"
        >
          Messages do not get out. The oldest was written{' '}
          {ago(channel.waitingSince)}
          {channel.lastError
            ? `, and the last try ended with ${channel.lastError}`
            : ''}
          . The app tries again by itself. Tell the people who have to know, and
          check ALERT_WEBHOOK_URL.
        </p>
      )}
      <InfoList>
        <InfoRow
          label="The app last looked"
          value={checkedAt ? ago(checkedAt) : 'Not yet'}
        />
        <InfoRow label="Messages go to" value={channelInWords(watch, isDemo)} />
        <InfoRow
          label="If the app itself falls silent"
          value={outsideInWords(watch, isDemo, ago)}
        />
      </InfoList>
    </div>
  )
}

/**
 * What is watched and how each part stands. An alert that never comes says
 * nothing by itself, so this shows that somebody looked.
 */
export function Watched({ isDemo }: { isDemo: boolean }) {
  const query = useQuery({
    ...alertWatchQueryOptions(),
    refetchInterval: ALERTS_REFETCH_MS,
  })
  const watch = query.data
  return (
    <ContentState
      status={
        query.isPending ? 'loading' : showsLoadError(query) ? 'error' : 'ready'
      }
      minHeight="16rem"
      loadingLabel="Loading what is watched"
      loading={<Skeleton className="h-64 w-full" />}
      error={{
        title: 'The watch did not load',
        description: errorMessage(query.error, 'Try again in a moment.'),
        onRetry: () => void query.refetch(),
      }}
    >
      {watch && (
        <div className="flex flex-col gap-4">
          <NotLoadedAgain query={query} />
          <Reach watch={watch} at={query.dataUpdatedAt} isDemo={isDemo} />
          <Card padding="none" className="overflow-hidden">
            <DataTable
              columns={columns}
              rows={watch.watched}
              rowKey={(row) => row.id}
              caption="What is watched, and how it stands"
              empty={{
                title: 'The app has not looked yet',
                description:
                  'It looks for the first time with the next run of background work.',
              }}
            />
          </Card>
        </div>
      )}
    </ContentState>
  )
}
