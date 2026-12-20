import { Card, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { OutboxEvents } from '~components/ops/outbox/OutboxEvents'
import { OutboxOverview } from '~components/ops/outbox/OutboxOverview'
import { DemoSwitchesNote } from '~components/ops/outbox/DemoSwitchesNote'
import { OutboxSwitches } from '~components/ops/outbox/OutboxSwitches'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Outbox',
  path: '/ops/outbox',
  noIndex: true,
})

export default async function OutboxPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading the outbox is another
  if (!access.permissions.includes('ops:outbox:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canManage = access.permissions.includes('ops:outbox:manage')

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Outbox
        </Typography>
        <Typography tone="muted">
          {canManage
            ? 'The follow-up work of every flow, and the switches that stop it. Look here before you touch anything: a stuck record is often explained by a dead event. Requeueing and the switches ask for your authenticator code, and each change is written to the audit log.'
            : 'The follow-up work of every flow, and the switches that stop it. A stuck record is often explained by a dead event. Your role can read this and cannot change it.'}
        </Typography>
      </div>

      <section aria-labelledby="outbox-now" className="flex flex-col gap-4">
        <Typography variant="h3" as="h2" id="outbox-now">
          How it stands
        </Typography>
        <OutboxOverview />
      </section>

      <section
        aria-labelledby="outbox-switches"
        className="flex flex-col gap-4"
      >
        <Typography variant="h3" as="h2" id="outbox-switches">
          Switches
        </Typography>
        <DemoSwitchesNote />
        <OutboxSwitches />
      </section>

      <section aria-labelledby="outbox-events" className="flex flex-col gap-4">
        <Typography variant="h3" as="h2" id="outbox-events">
          Events
        </Typography>
        <Card padding="none" className="overflow-hidden">
          <OutboxEvents />
        </Card>
      </section>
    </div>
  )
}
