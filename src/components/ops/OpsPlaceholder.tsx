import { Construction } from 'lucide-react'

import { Card, EmptyState, Typography } from '@acme/ui'
import type { Permission } from '~domain/authz/permissions'
import { AreaNotice } from '~components/app/AreaNotice'
import { getPageAccess } from '~server/pages/access'

/**
 * A screen of the console that is not built yet. Its link is in the
 * nav, so the page exists and says so plainly, behind the same
 * permission the screen will need. The area that builds the screen
 * replaces the page, and the last one to do so removes this file.
 */
export async function OpsPlaceholder({
  title,
  permission,
}: {
  title: string
  permission: Permission
}) {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!access.permissions.includes(permission)) {
    return <AreaNotice kind="forbidden" />
  }

  return (
    <div className="flex flex-col gap-6">
      <Typography variant="h2" as="h1">
        {title}
      </Typography>
      <Card>
        <EmptyState
          icon={<Construction />}
          title="This screen arrives with v0.5"
          description="It is on its way. Nothing here can be changed yet."
        />
      </Card>
    </div>
  )
}
