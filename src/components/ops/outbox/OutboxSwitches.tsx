'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'

import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ContentState,
  DataTable,
  Skeleton,
  type DataTableColumn,
} from '@acme/ui'
import { useMe } from '~components/auth/use-me'
import { formatListTime } from '~components/ops/format'
import {
  OUTBOX_SWITCH_NOTE_LABELS,
  OUTBOX_SWITCH_NOTES_FOR,
} from '~domain/outbox/ops-gate'
import { eventTypeWords } from '~domain/outbox/words'
import { opsAction, OpsActions } from '~components/ops/OpsAction'
import { InWords } from '~components/ops/record/parts'
import { api } from '~lib/api/client'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  emergencyStopQueryKey,
  outboxSummaryQueryOptions,
  switchesQueryOptions,
  type OutboxSwitch,
} from './outbox-query'

const SWITCH = '/api/ops/v1/switches/{key}'

const notesFor = (turningOn: boolean) =>
  OUTBOX_SWITCH_NOTES_FOR[turningOn ? 'on' : 'off'].map((value) => ({
    value,
    label: OUTBOX_SWITCH_NOTE_LABELS[value],
  }))

/** What turning a switch on or off asks, says and does, in words. */
function copyOf(item: OutboxSwitch) {
  const on = !item.on
  if (item.kind === 'emergency_stop') {
    return on
      ? {
          label: 'Turn on the emergency stop',
          title: 'Turn on the emergency stop?',
          description: `This stops ${item.stops.charAt(0).toLowerCase()}${item.stops.slice(1)} Customers can still sign in and send requests, which wait.`,
          success:
            'The emergency stop is on. Nothing runs until someone turns it off.',
        }
      : {
          label: 'Turn off the emergency stop',
          title: 'Turn off the emergency stop?',
          description:
            'Background work starts again at once, and the events that waited run in order.',
          success: 'The emergency stop is off. Background work runs again.',
        }
  }
  const type = eventTypeWords(item.eventType ?? '')
  return on
    ? {
        label: 'Pause',
        title: `Pause "${type}"?`,
        description: `This stops ${item.stops.charAt(0).toLowerCase()}${item.stops.slice(1)}`,
        success: `Paused. Events of the type "${type}" wait until it runs again.`,
      }
    : {
        label: 'Run again',
        title: `Let "${type}" run again?`,
        description: 'The events of this type that waited run in order.',
        success: `Running again. Events of the type "${type}" are handled.`,
      }
}

/** The button that turns one switch on or off, with its confirm. */
function SwitchAction({ item }: { item: OutboxSwitch }) {
  const queryClient = useQueryClient()
  const switches = switchesQueryOptions()
  const turningOn = !item.on
  const copy = copyOf(item)

  const refetch = () =>
    Promise.all([
      queryClient.refetchQueries({ queryKey: switches.queryKey }),
      queryClient.invalidateQueries({
        queryKey: outboxSummaryQueryOptions().queryKey,
      }),
      queryClient.invalidateQueries({ queryKey: emergencyStopQueryKey }),
    ])
  const onDone = async (set: OutboxSwitch) => {
    // The banner of every page shows it at once
    if (set.kind === 'emergency_stop') {
      queryClient.setQueryData(emergencyStopQueryKey, set.on)
    }
    queryClient.setQueryData<{ switches: OutboxSwitch[] }>(
      switches.queryKey,
      (old) =>
        old
          ? {
              switches: old.switches.map((known) =>
                known.key === set.key ? set : known
              ),
            }
          : old
    )
    await queryClient.invalidateQueries({
      queryKey: outboxSummaryQueryOptions().queryKey,
    })
  }

  return (
    <OpsActions
      record={{ id: item.key, version: item.version }}
      refetch={refetch}
      permission="ops:outbox:manage"
      readOnlyMessage="Your role can look at the switches but cannot change them."
      staleMessage={() =>
        'This switch changed while you were looking at it. The latest version is shown now. Check it, then decide again.'
      }
      actions={[
        opsAction({
          id: 'set',
          label: copy.label,
          // Every row's button reads Pause or Run again: say which type
          ...(item.eventType
            ? { hiddenLabel: eventTypeWords(item.eventType) }
            : {}),
          gate: item.actions.set,
          operationId: 'setOutboxSwitch',
          size: item.kind === 'handler' ? 'sm' : 'md',
          variant:
            item.kind === 'emergency_stop' && turningOn ? 'danger' : 'outline',
          confirm: {
            title: copy.title,
            description: copy.description,
            confirmLabel: copy.label,
            tone: turningOn ? 'danger' : 'default',
            note: {
              label: 'Why',
              placeholder: 'Choose a reason',
              options: notesFor(turningOn),
              missing: 'Choose why it is set.',
            },
          },
          send: async (body, header) => {
            const { data } = await api.PUT(SWITCH, {
              params: { path: { key: item.key }, header },
              body: { ...body, value: turningOn },
            })
            // A failure is thrown by the client, so an answer is here
            if (!data) throw new Error('No answer')
            return data
          },
          onDone,
          success: copy.success,
        }),
      ]}
    />
  )
}

/** Who changed it last, and when. Nothing for one that never was. */
function changedText(item: OutboxSwitch): string | null {
  if (!item.changedBy || !item.changedAt) return null
  const who = item.changedBy.name ?? item.changedBy.id
  return `${who}, ${formatListTime(item.changedAt)}`
}

const StateBadge = ({ item }: { item: OutboxSwitch }) =>
  item.kind === 'emergency_stop' ? (
    <Badge tone={item.on ? 'danger' : 'success'}>
      {item.on ? 'On: nothing runs' : 'Off: background work runs'}
    </Badge>
  ) : (
    <Badge tone={item.on ? 'warning' : 'neutral'}>
      {item.on ? 'Paused' : 'Running'}
    </Badge>
  )

const columns: DataTableColumn<OutboxSwitch>[] = [
  {
    id: 'type',
    header: 'Event type',
    grow: true,
    cell: (item) =>
      item.eventType && (
        <InWords words={eventTypeWords(item.eventType)} code={item.eventType} />
      ),
  },
  {
    id: 'state',
    header: 'State',
    width: '7rem',
    onSmall: 'aside',
    cell: (item) => <StateBadge item={item} />,
  },
  {
    id: 'changed',
    header: 'Last changed',
    width: '16rem',
    onSmall: 'line',
    cell: (item) => changedText(item),
  },
]

/** The button of a row, for a role that may press it. */
const actionColumn: DataTableColumn<OutboxSwitch> = {
  id: 'action',
  header: 'Change',
  width: '9rem',
  cell: (item) => (
    // What the server answers stands above the button, on lines of its own
    <div className="max-w-xs whitespace-normal">
      <SwitchAction item={item} />
    </div>
  ),
}

/**
 * The emergency stop, and the pause of each type of event, each with
 * its state, who changed it last and the button that changes it. Every
 * change asks for a reason, and the emergency stop says first what it
 * stops.
 */
export function OutboxSwitches() {
  const switches = useQuery(switchesQueryOptions())
  const all = switches.data?.switches ?? []
  const stop = all.find((item) => item.kind === 'emergency_stop')
  const handlers = all.filter((item) => item.kind === 'handler')
  // A role that only reads is told so once, and not in every row
  const { data: me } = useMe()
  const canChange = me?.permissions.includes('ops:outbox:manage') ?? false

  return (
    <div className="flex flex-col gap-6">
      <Card padding="none" className="gap-4 p-4">
        <CardHeader>
          <CardTitle as="h3">Emergency stop</CardTitle>
          <CardDescription>
            For when background work does harm and has to stop now. Turn it off
            once the cause is fixed.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ContentState
            status={
              switches.isPending
                ? 'loading'
                : showsLoadError(switches)
                  ? 'error'
                  : 'ready'
            }
            minHeight="6rem"
            loadingLabel="Loading the switches"
            loading={<Skeleton className="h-16 w-full" />}
            error={{
              title: 'The switches did not load',
              description: errorMessage(
                switches.error,
                'Try again in a moment.'
              ),
              onRetry: () => void switches.refetch(),
            }}
          >
            {stop && (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-3">
                  <StateBadge item={stop} />
                  <span className="text-body-sm text-fg-muted">
                    {changedText(stop)}
                  </span>
                </div>
                <p className="text-body-sm text-fg-muted">
                  While it is on it stops: {stop.stops}
                </p>
                <SwitchAction item={stop} />
              </div>
            )}
          </ContentState>
        </CardContent>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <CardHeader className="border-b border-border p-4">
          <CardTitle as="h3">Pause one type of event</CardTitle>
          <CardDescription>
            Stops the work on one type and leaves the others running. Its events
            wait, and so do the later events of the same record.
          </CardDescription>
        </CardHeader>
        <DataTable
          columns={canChange ? [...columns, actionColumn] : columns}
          rows={switches.data ? handlers : undefined}
          rowKey={(item) => item.key}
          caption="The pause of each type of event"
          loading={switches.isPending}
          error={
            showsLoadError(switches)
              ? {
                  title: 'The switches did not load',
                  description: errorMessage(
                    switches.error,
                    'Try again in a moment.'
                  ),
                  onRetry: () => void switches.refetch(),
                }
              : null
          }
          empty={{ title: 'There is no type of event to pause' }}
        />
      </Card>
    </div>
  )
}
