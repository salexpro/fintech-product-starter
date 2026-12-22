import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Building2, UserRoundPlus } from 'lucide-react'
import type { ReactNode } from 'react'

import { Button, Card, CardHeader, CardTitle, Typography } from '@acme/ui'
import { EnterButton } from '~components/demo/EnterButton'
import {
  firstNameOf,
  landingFor,
  NEW_BUSINESS_LINE,
  NEW_CUSTOMER_LINE,
  SIGNED_OUT_LINE,
} from '~components/demo/landing'
import { TOUR, TOUR_TITLE } from '~components/demo/tour'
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
          One click and you are in. The money and the people are made up, and
          other visitors use the same people.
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
            Follow one payment. After each step, press Switch person at the top
            to come back here.
          </Typography>
        </div>
        <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {TOUR.map((step, index) => {
            const firstName = firstNameOf(personaByKey(step.persona)!.name)
            return (
              <li
                key={step.href}
                className="flex flex-col gap-3 rounded-card border border-border bg-surface p-5 shadow-card"
              >
                <span
                  aria-hidden
                  className="grid size-7 shrink-0 place-items-center rounded-pill bg-brand-subtle text-label text-brand-fg tabular-nums"
                >
                  {index + 1}
                </span>
                <Typography variant="h4" as="h3">
                  {step.title}
                </Typography>
                <p className="grow text-body-sm text-fg-muted">{step.what}</p>
                <TourLink
                  href={step.href}
                  screen={step.screen}
                  persona={step.persona}
                  firstName={firstName}
                  signedInAs={signedInAs}
                />
              </li>
            )
          })}
        </ol>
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
        note="Every visitor shares them, so someone may have decided a case already."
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
                </CardHeader>
                <p className="text-body-sm">{persona.about}.</p>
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
