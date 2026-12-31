import { DatabaseZap, PlugZap, ShieldX } from 'lucide-react'
import type { ReactNode } from 'react'

import { Button, EmptyState } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'

const notices = {
  /** This deployment has no database, or its auth provider is a stub. */
  not_configured: {
    icon: <PlugZap />,
    title: 'This area is not set up on this deployment',
    description:
      'Sign-in and the product pages need a database, and this deployment has none yet. The rest of the site works as usual.',
  },
  /** The database is there and does not answer. */
  unavailable: {
    icon: <DatabaseZap />,
    title: 'This is not available right now',
    description:
      'We could not reach the service behind this page. Nothing was changed. Try again in a moment.',
  },
  /**
   * Staff, on a page of the console their role does not open. They are
   * in the right area, so it does not tell them whom the console is for.
   */
  no_permission: {
    icon: <ShieldX />,
    title: 'Your role does not open this page',
    description:
      'It belongs to another role in the console. If you need it, ask an ops admin.',
  },
  /** Signed in, without the permission for this area. */
  forbidden: {
    icon: <ShieldX />,
    title: 'You do not have access to this area',
    description:
      'The ops console is for staff. If you think you should have access, ask an ops admin.',
  },
} as const

/**
 * A calm page for an area that cannot be shown: not set up, not
 * reachable, not for this person, or not for their role. It replaces the area, so nothing
 * behind it renders, and its title is the page's heading.
 */
export function AreaNotice({
  kind,
  action,
  standalone = false,
}: {
  kind: keyof typeof notices
  /** Replaces the link back to the home page. */
  action?: ReactNode
  /**
   * True where the notice stands in for a whole area's layout. It is
   * then the page's main landmark. A page inside a layout leaves it
   * out, because the layout has a main landmark already, and a page
   * has only one.
   */
  standalone?: boolean
}) {
  const notice = notices[kind]
  const Container = standalone ? 'main' : 'div'
  return (
    <Container
      id={standalone ? 'main' : undefined}
      className="grid min-h-frame place-items-center px-4"
    >
      <EmptyState
        role={kind === 'unavailable' ? 'alert' : undefined}
        icon={notice.icon}
        title={
          <span role="heading" aria-level={1}>
            {notice.title}
          </span>
        }
        description={notice.description}
        action={
          action ??
          (kind === 'no_permission' ? (
            <Button asChild variant="outline">
              <Link href="/ops">Back to the console</Link>
            </Button>
          ) : (
            <Button asChild variant="outline">
              <Link href="/">Go to the home page</Link>
            </Button>
          ))
        }
      />
    </Container>
  )
}
