import { ArrowRight } from 'lucide-react'
import Link from 'next/link'

import { Button, InfoCard } from '@acme/ui'
import type { CustomerKind } from '~domain/customers/customer'
import type {
  Capability,
  IneligibleReason,
} from '~domain/eligibility/capabilities'

interface Way {
  title: string
  /** What follows from it, for the person. */
  body: string
  /** Where to go to change it. */
  link?: { href: string; label: string }
}

const SUPPORT = { href: 'mailto:support@example.org', label: 'Contact support' }

/** The way on for each reason an action can be closed. */
function wayOn(reason: IneligibleReason, kind: CustomerKind): Way | null {
  switch (reason) {
    case 'IDENTITY_NOT_VERIFIED':
      return {
        title: 'Finish your verification to move money',
        body: 'It takes a few questions and a short check.',
        link:
          kind === 'business'
            ? { href: '/app/business', label: 'Verify your business' }
            : { href: '/app/onboarding', label: 'Verify your identity' },
      }
    case 'SECOND_FACTOR_REQUIRED':
      return {
        title: 'Set up an authenticator app to send money out',
        body: 'Every withdrawal asks for a code from it.',
        link: { href: '/app/settings/security', label: 'Set it up' },
      }
    case 'IDENTITY_DECLINED':
      return {
        title: 'We could not verify you',
        body: 'We cannot take a new application here.',
        link: SUPPORT,
      }
    case 'ACCOUNT_RESTRICTED':
      return {
        title: 'Your account is restricted for now',
        body: 'You can look at everything and cannot move money.',
        link: SUPPORT,
      }
    case 'ACCOUNT_CLOSED':
      return { title: 'This account is closed', body: 'Nothing can be moved.' }
    // Said by the page itself, which then has no form to show
    default:
      return null
  }
}

/**
 * Above a form that is closed to this customer: why, and the way to open
 * it. The form under it stays, disabled, so they see what there will be.
 * The page asks the rules on the server, so the notice is there from the
 * first paint, and the server asks them again on the write.
 */
export function GateNotice({
  capability,
  kind = 'person',
  narrow = false,
}: {
  capability: Capability
  kind?: CustomerKind
  /** In a column with no room for the link beside the words. */
  narrow?: boolean
}) {
  const way = capability.allowed ? null : wayOn(capability.reason, kind)
  if (!way) return null
  const { title, body, link } = way
  const button = link && (
    <Button asChild size="sm">
      {link.href.startsWith('mailto:') ? (
        <a href={link.href}>{link.label}</a>
      ) : (
        <Link href={link.href}>
          {link.label}
          <ArrowRight aria-hidden />
        </Link>
      )}
    </Button>
  )
  return (
    <InfoCard tone="warning" title={title} action={!narrow && button}>
      {body}
      {narrow && button && <div className="mt-3">{button}</div>}
    </InfoCard>
  )
}
