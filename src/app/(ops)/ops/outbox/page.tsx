import { Card, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { OutboxEvents } from '~components/ops/outbox/OutboxEvents'
import {
  OutboxByType,
  OutboxOverview,
} from '~components/ops/outbox/OutboxOverview'
import { DemoSwitchesNote } from '~components/ops/outbox/DemoSwitchesNote'
import { OutboxSwitches } from '~components/ops/outbox/OutboxSwitches'
import { PageHeader } from '~components/ops/PageHeader'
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
      <div className="flex flex-col gap-5">
        <PageHeader title="Outbox">
          {canManage
            ? 'The follow-up work of every payment, and the switches that stop it. A stuck record is often explained by a dead event: fix the cause, then requeue it.'
            : 'The follow-up work of every payment, and the switches that stop it. Your role can read this and cannot change it.'}
        </PageHeader>
        <OutboxOverview />
        <section aria-labelledby="outbox-events">
          <h2 id="outbox-events" className="sr-only">
            Events
          </h2>
          <Card padding="none" className="overflow-hidden">
            <OutboxEvents />
          </Card>
        </section>
      </div>

      <section
        aria-labelledby="outbox-switches"
        className="flex flex-col gap-3"
      >
        <Typography variant="h4" as="h2" id="outbox-switches">
          Switches
        </Typography>
        <DemoSwitchesNote />
        <OutboxSwitches />
      </section>

      <section aria-labelledby="outbox-types" className="flex flex-col gap-3">
        <Typography variant="h4" as="h2" id="outbox-types">
          Events by type
        </Typography>
        <Card padding="none" className="overflow-hidden">
          <OutboxByType />
        </Card>
      </section>
    </div>
  )
}
