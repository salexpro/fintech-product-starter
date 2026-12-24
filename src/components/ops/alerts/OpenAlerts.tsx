'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight } from 'lucide-react'
import Link from 'next/link'

import { Badge, Card, ContentState, Skeleton, Typography } from '@acme/ui'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { TEXT_LINK } from '~components/ops/text-link'
import { ALERT_GATE_MESSAGES } from '~domain/alerts/gate'
import { durationInWords } from '~domain/shared/time-words'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { AlertMessages } from './AlertMessages'
import { NotLoadedAgain } from './NotLoadedAgain'
import {
  ALERTS_REFETCH_MS,
  openAlertsQueryOptions,
  screenName,
  SEVERITY_BADGES,
  type Alert,
} from './alerts-query'

interface AlertList {
  alerts: Alert[]
  nextCursor: string | null
}

const since = (iso: string, at: number) =>
  durationInWords(at - new Date(iso).getTime())

/** "I'm on it", and who is. */
function Taking({ alert, headingId }: { alert: Alert; headingId: string }) {
  const queryClient = useQueryClient()
  const { queryKey } = openAlertsQueryOptions()
  const listed = () => queryClient.getQueryData<AlertList>(queryKey)
  return (
    <OpsActions
      record={alert}
      refetch={() => queryClient.refetchQueries({ queryKey })}
      staleMessage={() => {
        const by = listed()?.alerts.find(({ id }) => id === alert.id)?.taken?.by
        return (
          by &&
          `${by.name ?? by.id} took this while you were looking at it. The latest version is shown now. If you are on it instead, take it over.`
        )
      }}
      focusOnClose={headingId}
      permission="ops:alerts:take"
      readOnlyMessage={ALERT_GATE_MESSAGES.ALERT_TAKE_NOT_PERMITTED}
      actions={[
        opsAction({
          id: 'take',
          label:
            alert.taken && alert.actions.take.allowed
              ? 'Take it over'
              : "I'm on it",
          hiddenLabel: alert.title,
          gate: alert.actions.take,
          operationId: 'takeAlert',
          variant: 'outline',
          send: async (body, header) => {
            const { data } = await api.POST(
              '/api/ops/v1/alerts/{alertId}/take',
              { params: { path: { alertId: alert.id }, header }, body }
            )
            // A failure is thrown by the client, so an answer is here
            if (!data) throw new Error('No answer')
            return data
          },
          onDone: (taken: Alert) => {
            queryClient.setQueryData<AlertList>(
              queryKey,
              (known) =>
                known && {
                  ...known,
                  alerts: known.alerts.map((one) =>
                    one.id === taken.id ? taken : one
                  ),
                }
            )
          },
          success:
            'The others see that you are on it. It is over once the problem is gone.',
        }),
      ]}
    />
  )
}

function AlertCard({ alert, at }: { alert: Alert; at: number }) {
  const headingId = `alert-${alert.id}`
  const badge = SEVERITY_BADGES[alert.severity]
  return (
    <Card
      role="region"
      aria-labelledby={headingId}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Badge tone={badge.tone}>{badge.label}</Badge>
        <Typography variant="h4" as="h3" id={headingId} tabIndex={-1}>
          {alert.title}
        </Typography>
        <span className="text-body-sm text-fg-muted sm:ml-auto">
          Open for {since(alert.openedAt, at)}
        </span>
      </div>
      <div className="flex max-w-prose flex-col gap-2">
        <Typography>{alert.detail}</Typography>
        <Typography tone="muted">{alert.todo}</Typography>
        <Link
          href={alert.screen}
          className={`inline-flex w-fit items-center gap-1 ${TEXT_LINK}`}
        >
          Go to {screenName(alert.screen)}
          <ArrowRight aria-hidden className="size-4" />
        </Link>
      </div>
      <div className="flex flex-col gap-3 border-t border-border pt-4">
        <Typography variant="body-sm">
          {alert.taken
            ? `${alert.taken.by.name ?? alert.taken.by.id} has been on it for ${since(alert.taken.at, at)}.`
            : 'Nobody is on it.'}
        </Typography>
        <Taking alert={alert} headingId={headingId} />
        <AlertMessages messages={alert.messages} />
      </div>
    </Card>
  )
}

/** What is wrong now, a card for each problem. */
export function OpenAlerts() {
  const query = useQuery({
    ...openAlertsQueryOptions(),
    refetchInterval: ALERTS_REFETCH_MS,
  })
  const alerts = query.data?.alerts ?? []
  return (
    <div className="flex flex-col gap-4">
      <NotLoadedAgain query={query} />
      <ContentState
        status={
          query.isPending
            ? 'loading'
            : showsLoadError(query)
              ? 'error'
              : alerts.length === 0
                ? 'empty'
                : 'ready'
        }
        minHeight="10rem"
        loadingLabel="Loading the open alerts"
        loading={<Skeleton className="h-40 w-full" />}
        error={{
          title: 'The alerts did not load',
          description: errorMessage(query.error, 'Try again in a moment.'),
          onRetry: () => void query.refetch(),
        }}
        empty={{
          title: 'No alert is open',
          description: 'When money stops moving, one shows up here.',
        }}
      >
        <ul aria-label="Open alerts" className="flex flex-col gap-4">
          {alerts.map((alert) => (
            <li key={alert.id}>
              <AlertCard alert={alert} at={query.dataUpdatedAt} />
            </li>
          ))}
        </ul>
      </ContentState>
    </div>
  )
}
