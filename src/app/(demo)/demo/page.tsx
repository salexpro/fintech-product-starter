import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Building2, UserRoundPlus } from 'lucide-react'
import type { ReactNode } from 'react'

import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  Typography,
} from '@acme/ui'
import { EnterButton } from '~components/demo/EnterButton'
import {
  firstNameOf,
  landingFor,
  NEW_BUSINESS_LINE,
  NEW_CUSTOMER_LINE,
  BEFORE_ONBOARDING_LINE,
  SIGNED_OUT_LINE,
} from '~components/demo/landing'
import { MORE_TO_TRY, TOUR, TOUR_TITLE } from '~components/demo/tour'
import { TourLink } from '~components/demo/TourLink'
import { AUTHOR_ANCHOR, AuthorStrip } from '~components/marketing/AuthorCard'
import type { Role } from '~domain/authz/roles'
import {
  PERSONAS,
  personaByKey,
  type Persona,
  type PersonaKey,
} from '~domain/demo/personas'
import { safeNextPath } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Try the demo',
  description:
    'Pick a person and use the app as them: a customer who moves money, a new customer, or staff in the ops console.',
  path: '/demo',
  noIndex: true,
})

interface Viewer {
  name: string
  roles: Role[]
  persona: Persona | null
}

const isCustomer = (persona: Persona) => persona.roles.includes('customer')

/**
 * The way into the public demo: follow the tour, pick a person and be
 * inside the app as them, or start as a new customer. The tour comes
 * first: it is the one path a first visit can follow from end to end.
 * Demo mode only: anywhere else it is not there at all.
 */
export default async function DemoPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>
}) {
  if (!demoMode()) notFound()

  const { next } = await searchParams
  const given = Array.isArray(next) ? next[0] : next
  // Where a page that needed a session was going, checked like sign-in
  // checks it
  const goingTo = given === undefined ? null : safeNextPath(given)

  const access = await getPageAccess()
  const viewer: Viewer | null =
    access.status === 'ready'
      ? {
          name: access.session.user.name,
          roles: access.roles,
          persona:
            PERSONAS.find((persona) => persona.id === access.session.user.id) ??
            null,
        }
      : null
  const signedInAs = viewer?.persona?.key ?? null

  return (
    <div className="flex flex-col gap-12">
      <header className="flex max-w-2xl flex-col gap-3">
        <Typography variant="h1">Try the demo</Typography>
        <Typography variant="body-lg" tone="muted">
          Pick a person and you are in the app as them, with one click. The
          money, the market and the people are made up. Other visitors use the
          same people, so you may see moves that are not yours.
        </Typography>
        {!viewer && goingTo && (
          <p className="rounded-control bg-info-10 px-3 py-2 text-body-sm text-info-100">
            {SIGNED_OUT_LINE}
          </p>
        )}
        {access.status === 'unavailable' && (
          <p
            role="alert"
            className="rounded-control bg-danger-10 px-3 py-2 text-body-sm text-danger-100"
          >
            The demo cannot be reached right now. Try again in a moment.
          </p>
        )}
      </header>

      {viewer && (
        <Card
          variant="muted"
          padding="md"
          className="sm:flex-row sm:items-center sm:justify-between"
        >
          <p className="text-body">
            You are signed in as{' '}
            <strong className="font-semibold">{viewer.name}</strong>. Carry on,
            or pick someone else below to switch.
          </p>
          <Button asChild variant="outline" className="shrink-0">
            <Link href={landingFor(viewer.roles, goingTo)}>
              Carry on as {firstNameOf(viewer.name)}
            </Link>
          </Button>
        </Card>
      )}

      <section aria-labelledby="tour-title" className="flex flex-col gap-4">
        <div className="flex max-w-2xl flex-col gap-2">
          <Typography id="tour-title" variant="h2" as="h2">
            {TOUR_TITLE}
          </Typography>
          <Typography tone="muted">
            A payment is stopped by a check, a person lets it go, and the books
            show where the money went. For each next step, press Switch person
            at the top of the page to come back here.
          </Typography>
        </div>
        <ol className="flex flex-col gap-3">
          {TOUR.map((step, index) => {
            const persona = personaByKey(step.persona)!
            return (
              <li
                key={step.href}
                className="flex gap-3 rounded-card border border-border bg-surface p-4"
              >
                <span
                  aria-hidden
                  className="grid size-7 shrink-0 place-items-center rounded-pill bg-brand-subtle text-label text-brand-fg tabular-nums"
                >
                  {index + 1}
                </span>
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="text-body-sm">
                    <span className="font-semibold">
                      {firstNameOf(persona.name)}:
                    </span>{' '}
                    {step.what}
                  </p>
                  {step.ifShort && (
                    <p className="text-body-sm text-fg-muted">{step.ifShort}</p>
                  )}
                  <TourLink
                    href={step.href}
                    screen={step.screen}
                    persona={step.persona}
                    signedInAs={signedInAs}
                  />
                </div>
              </li>
            )
          })}
        </ol>

        <div className="mt-4 flex max-w-2xl flex-col gap-2">
          <Typography id="more-title" variant="h3" as="h3">
            More to try
          </Typography>
        </div>
        <ul aria-labelledby="more-title" className="flex flex-col gap-4">
          {MORE_TO_TRY.map((item) => (
            <li key={item.title} className="flex flex-col items-start gap-1">
              <p className="text-body-sm">
                <span className="font-semibold">{item.title}.</span> {item.what}
              </p>
              <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
                <span className="text-body-sm text-fg-muted">{item.who}</span>
                {item.links.map((link) => (
                  <TourLink
                    key={link.href}
                    href={link.href}
                    screen={link.screen}
                    persona={item.as}
                    signedInAs={signedInAs}
                  />
                ))}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <PersonaGroup
        id="customers"
        title="Customers"
        personas={PERSONAS.filter(isCustomer)}
        signedInAs={signedInAs}
        goingTo={goingTo}
      >
        <li>
          <Card padding="md" className="h-full">
            <CardHeader>
              <span
                aria-hidden
                className="mb-1 grid size-10 place-items-center rounded-control bg-brand-subtle text-brand-fg [&_svg]:size-5"
              >
                <UserRoundPlus />
              </span>
              <CardTitle as="h3">Start as a new customer</CardTitle>
              <CardDescription>
                A customer of your own, with a made-up name.
              </CardDescription>
            </CardHeader>
            <p className="text-body-sm">{NEW_CUSTOMER_LINE}</p>
            <div className="mt-auto">
              <EnterButton entry="new_customer">
                Start as a new customer
              </EnterButton>
            </div>
          </Card>
        </li>
        <li>
          <Card padding="md" className="h-full">
            <CardHeader>
              <span
                aria-hidden
                className="mb-1 grid size-10 place-items-center rounded-control bg-brand-subtle text-brand-fg [&_svg]:size-5"
              >
                <Building2 />
              </span>
              <CardTitle as="h3">Start as a business</CardTitle>
              <CardDescription>
                A new customer of your own, who applies for a company.
              </CardDescription>
            </CardHeader>
            <p className="text-body-sm">{NEW_BUSINESS_LINE}</p>
            <div className="mt-auto">
              <EnterButton entry="new_business">
                Start as a business
              </EnterButton>
            </div>
          </Card>
        </li>
      </PersonaGroup>

      <PersonaGroup
        id="staff"
        title="Staff"
        note="What each of them starts with is shared by every visitor, so an earlier one may have decided it already. The tour brings a hold of your own."
        personas={PERSONAS.filter((persona) => !isCustomer(persona))}
        signedInAs={signedInAs}
        goingTo={goingTo}
      />

      {/* Who built it, and the way to them: a visitor comes back here between people */}
      <AuthorStrip moreHref={`/#${AUTHOR_ANCHOR}`} />
    </div>
  )
}

function PersonaGroup({
  id,
  title,
  personas,
  signedInAs,
  goingTo,
  note,
  children,
}: {
  id: string
  title: string
  /** One line under the title, about the whole group. */
  note?: string
  personas: readonly Persona[]
  signedInAs: PersonaKey | null
  goingTo: string | null
  children?: ReactNode
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-4">
      <div className="flex max-w-2xl flex-col gap-2">
        <Typography id={`${id}-title`} variant="h2" as="h2">
          {title}
        </Typography>
        {note && <Typography tone="muted">{note}</Typography>}
      </div>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {personas.map((persona) => {
          const firstName = firstNameOf(persona.name)
          const to = landingFor(persona.roles, goingTo)
          return (
            <li key={persona.key}>
              <Card padding="md" className="h-full">
                <CardHeader>
                  <CardTitle as="h3">{persona.name}</CardTitle>
                  <CardDescription>{persona.about}.</CardDescription>
                </CardHeader>
                <p className="text-body-sm">{persona.startsWith}</p>
                {isCustomer(persona) && !persona.authenticator && (
                  <p className="text-body-sm text-fg-muted">
                    {BEFORE_ONBOARDING_LINE}
                  </p>
                )}
                <div className="mt-auto">
                  {signedInAs === persona.key ? (
                    <Button asChild variant="outline" fullWidth>
                      <Link href={to}>Carry on as {firstName}</Link>
                    </Button>
                  ) : (
                    <EnterButton entry={{ persona: persona.key }} to={to}>
                      Continue as {firstName}
                    </EnterButton>
                  )}
                </div>
              </Card>
            </li>
          )
        })}
        {children}
      </ul>
    </section>
  )
}
