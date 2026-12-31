import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowRight, Building2, UserRoundPlus } from 'lucide-react'
import type { ReactNode } from 'react'

import { Avatar, Button, Typography } from '@acme/ui'
import { EnterButton } from '~components/demo/EnterButton'
import { SEE, seenFrom, type SeeKey } from '~components/demo/see'
import { HARD_PROBLEMS } from '~components/marketing/HowItIsBuilt'
import { NOBODY_NOTICES } from '~components/marketing/NobodyNotices'
import {
  firstNameOf,
  GOOD_FOR,
  landingFor,
  NEW_BUSINESS_LINE,
  NEW_CUSTOMER_LINE,
  OWN_BUSINESS_LINE,
  OWN_CUSTOMER_LINE,
  SIGNED_OUT_LINE,
} from '~components/demo/landing'
import { TOUR_CARDS, TOUR_INTRO, TOUR_TITLE } from '~components/demo/tour/steps'
import { TourText } from '~components/demo/tour/TourText'
import { AUTHOR_ANCHOR, AuthorStrip } from '~components/marketing/AuthorCard'
import type { Role } from '~domain/authz/roles'
import { PERSONAS, type Persona, type PersonaKey } from '~domain/demo/personas'
import {
  TOUR_FORM_PATH,
  TOUR_STEPS,
  tourNow,
  type Tour,
} from '~domain/demo/tour'
import { BUSINESS_START_PATH, VISITOR_START_PATH } from '~domain/demo/visitors'
import { DEMO_PATH, safeNextPath } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { pageVisitors } from '~server/demo/own-visitors'
import { pageTour } from '~server/demo/tour'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Try the demo',
  description:
    'Follow one payment in three minutes, or pick a person and use the app as them: a customer who moves money, or staff in the ops console.',
  path: DEMO_PATH,
  noIndex: true,
})

interface Viewer {
  id: string
  name: string
  roles: Role[]
  persona: Persona | null
}

const isCustomer = (persona: Persona) => persona.roles.includes('customer')

/**
 * The way into the public demo. The tour comes first, with the page's one
 * primary button: it is the path a first visit can follow from end to
 * end. Under it are the people, for somebody who would rather look
 * around. In the demo's build alone, and in demo mode only.
 */
export default async function DemoPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; see?: string | string[] }>
}) {
  if (!demoMode()) notFound()

  const { next, see } = await searchParams
  const seen = seenFrom(see)
  const given = Array.isArray(next) ? next[0] : next
  // Where a page that needed a session was going, checked like sign-in
  // checks it
  const goingTo = given === undefined ? null : safeNextPath(given)

  const access = await getPageAccess()
  const viewer: Viewer | null =
    access.status === 'ready'
      ? {
          id: access.session.user.id,
          name: access.session.user.name,
          roles: access.roles,
          persona:
            PERSONAS.find((persona) => persona.id === access.session.user.id) ??
            null,
        }
      : null

  return (
    <div className="flex flex-col gap-8 sm:gap-12">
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

      {seen && <SeeCard see={seen} />}

      <TourSection tour={await pageTour()} isFirst={!seen} />

      {/* Who built it, right after what they built */}
      <AuthorStrip moreHref={`/#${AUTHOR_ANCHOR}`} />

      <section aria-labelledby="people-title" className="flex flex-col gap-6">
        <div className="flex max-w-2xl flex-col gap-2">
          <Typography id="people-title" variant="h2" as="h2">
            Or pick someone and look around
          </Typography>
          {viewer && (
            <Typography tone="muted">
              You are signed in as{' '}
              <strong className="font-semibold text-fg">{viewer.name}</strong>.{' '}
              <Link
                href={landingFor(viewer.roles, goingTo)}
                className="rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                Carry on as {firstNameOf(viewer.name)}
              </Link>
              , or pick somebody else.
            </Typography>
          )}
        </div>
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <People
            id="customers"
            title="Customers"
            note="What one visitor does as them, the next one sees."
            personas={PERSONAS.filter(isCustomer)}
            signedInAs={viewer?.persona?.key ?? null}
            goingTo={goingTo}
            first={(await pageVisitors()).map(({ id, name, isBusiness }) => (
              <Person
                key={id}
                picture={<Picture name={name} />}
                name={name}
                line={isBusiness ? OWN_BUSINESS_LINE : OWN_CUSTOMER_LINE}
              >
                <ComeIn
                  entry={{ visitor: id }}
                  name={name}
                  // Where the decision they left to see is
                  to={
                    goingTo?.startsWith('/app')
                      ? goingTo
                      : isBusiness
                        ? BUSINESS_START_PATH
                        : VISITOR_START_PATH
                  }
                  signedIn={viewer?.id === id}
                />
              </Person>
            ))}
          >
            <Person
              picture={<UserRoundPlus />}
              name="A new customer"
              line={NEW_CUSTOMER_LINE}
            >
              <EnterButton entry="new_customer" variant="outline" size="sm">
                Start as a new customer
              </EnterButton>
            </Person>
            <Person
              picture={<Building2 />}
              name="A new business"
              line={NEW_BUSINESS_LINE}
            >
              <EnterButton entry="new_business" variant="outline" size="sm">
                Start as a business
              </EnterButton>
            </Person>
          </People>
          <People
            id="staff"
            title="Staff"
            note="Every visitor shares them, so someone may have decided a case already."
            personas={PERSONAS.filter((persona) => !isCustomer(persona))}
            signedInAs={viewer?.persona?.key ?? null}
            goingTo={goingTo}
          />
        </div>
      </section>
    </div>
  )
}

/** What the visitor came to see from a card of the landing page, one press away. */
function SeeCard({ see }: { see: SeeKey }) {
  const { as, line, ...seen } = SEE[see]
  const { problem } = [...HARD_PROBLEMS, NOBODY_NOTICES].find(
    (card) => card.see === see
  )!
  const person = PERSONAS.find((persona) => persona.key === as)
  return (
    <section
      aria-labelledby="see-title"
      className="flex flex-col items-start gap-4 rounded-card border border-brand/40 bg-surface p-6 shadow-card sm:flex-row sm:items-center sm:justify-between sm:gap-8 sm:p-8"
    >
      <div className="flex max-w-2xl flex-col gap-1">
        <Typography id="see-title" variant="h3" as="h2">
          {problem}
        </Typography>
        <Typography tone="muted">{line}</Typography>
      </div>
      <EnterButton
        entry={person ? { persona: person.key } : 'new_customer'}
        to={'to' in seen ? seen.to : undefined}
        size="lg"
        className="w-full shrink-0 sm:w-auto"
        fullWidth
      >
        {person
          ? `Continue as ${firstNameOf(person.name)}`
          : 'Start as a new customer'}
        <ArrowRight aria-hidden />
      </EnterButton>
    </section>
  )
}

/** The tour: what it is, the button that starts it, and its four steps. */
function TourSection({
  tour,
  isFirst,
}: {
  tour: Tour | null
  /** Whether its button is the one to press on this page. */
  isFirst: boolean
}) {
  return (
    <section
      id="tour"
      aria-labelledby="tour-title"
      className="grid scroll-mt-20 gap-8 rounded-card border border-brand/40 bg-surface p-6 shadow-card sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:gap-12"
    >
      <div className="flex flex-col items-start justify-center gap-4">
        <Typography id="tour-title" variant="h2" as="h2">
          {TOUR_TITLE}
        </Typography>
        <Typography tone="muted">{TOUR_INTRO}</Typography>
        <TourButtons tour={tour} isFirst={isFirst} />
      </div>
      <ol className="flex flex-col gap-4">
        {TOUR_CARDS.map((card, index) => (
          <li key={card.step} className="flex gap-4">
            <span
              aria-hidden
              className="grid size-7 shrink-0 place-items-center rounded-pill bg-brand-subtle text-label text-brand-fg tabular-nums"
            >
              {index + 1}
            </span>
            <div className="flex flex-col gap-1">
              <Typography variant="label" as="h3" className="leading-7">
                {card.title}
              </Typography>
              <p className="text-body-sm text-fg-muted">
                <TourText words={card.what} nameClass="text-fg" />
              </p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** Starts the tour, or goes on with the one that is under way. */
function TourButtons({
  tour,
  isFirst,
}: {
  tour: Tour | null
  isFirst: boolean
}) {
  const start = (
    look: Pick<Parameters<typeof EnterButton>[0], 'variant' | 'size'>,
    label: ReactNode
  ) => (
    <EnterButton
      {...look}
      entry={{ persona: 'jordan' }}
      to={TOUR_FORM_PATH}
      startsTour
      fullWidth
      className="w-full sm:w-auto"
    >
      {label}
    </EnterButton>
  )
  const now = tour && tourNow(tour, DEMO_PATH)
  if (!now || now.ended) {
    return start(
      { size: 'lg', variant: isFirst ? 'primary' : 'outline' },
      <>
        {now ? 'Take the tour again' : 'Start the tour'}
        <ArrowRight aria-hidden />
      </>
    )
  }
  // While the check looks at the payment there is nowhere to go but to it
  const { to, as } = now.go ?? {
    to: `/app/transfers/${tour.payment?.transferId}`,
    as: null,
  }
  const carryOn = (
    <>
      Carry on with the tour
      <ArrowRight aria-hidden />
    </>
  )
  return (
    <div className="flex w-full flex-col gap-2 sm:w-auto">
      <Typography variant="body-sm" tone="muted">
        You are at step {TOUR_STEPS.indexOf(now.step) + 1} of{' '}
        {TOUR_STEPS.length}.
      </Typography>
      <div className="flex flex-col gap-2 sm:flex-row">
        {as ? (
          <EnterButton entry={{ persona: as }} to={to} size="lg" fullWidth>
            {carryOn}
          </EnterButton>
        ) : (
          <Button asChild size="lg" className="w-full sm:w-auto">
            <Link href={to}>{carryOn}</Link>
          </Button>
        )}
        {start({ variant: 'ghost', size: 'lg' }, 'Start again')}
      </div>
    </div>
  )
}

/** One group of people, as a list to pick from. */
function People({
  id,
  title,
  personas,
  signedInAs,
  goingTo,
  note,
  first,
  children,
}: {
  id: string
  title: string
  /** One line under the title, about the whole group. */
  note: string
  personas: readonly Persona[]
  signedInAs: PersonaKey | null
  goingTo: string | null
  /** Before the personas. */
  first?: ReactNode
  children?: ReactNode
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="flex scroll-mt-20 flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <Typography id={`${id}-title`} variant="h4" as="h3">
          {title}
        </Typography>
        <Typography variant="body-sm" tone="muted">
          {note}
        </Typography>
      </div>
      <ul className="divide-y divide-border rounded-card border border-border bg-surface shadow-card sm:grid sm:grid-cols-[auto_minmax(0,1fr)_auto]">
        {first}
        {personas.map((persona) => (
          <Person
            key={persona.key}
            picture={<Picture name={persona.name} />}
            name={persona.name}
            line={GOOD_FOR[persona.key]}
          >
            <ComeIn
              entry={{ persona: persona.key }}
              name={firstNameOf(persona.name)}
              to={landingFor(persona.roles, goingTo)}
              signedIn={signedInAs === persona.key}
            />
          </Person>
        ))}
        {children}
      </ul>
    </section>
  )
}

const Picture = ({ name }: { name: string }) => (
  <Avatar name={name} aria-hidden className="size-10 text-label" />
)

/** The way in as somebody, or a link for who is signed in as them already. */
function ComeIn({
  entry,
  name,
  to,
  signedIn,
}: {
  entry: Parameters<typeof EnterButton>[0]['entry']
  name: string
  to: string
  signedIn: boolean
}) {
  return signedIn ? (
    <Button asChild variant="outline" size="sm">
      <Link href={to}>Carry on as {name}</Link>
    </Button>
  ) : (
    <EnterButton entry={entry} to={to} variant="outline" size="sm">
      Continue as {name}
    </EnterButton>
  )
}

/**
 * Somebody to be: a picture, what they are good for, and one button. The
 * rows share the columns of their list, so the buttons are equally wide.
 */
function Person({
  picture,
  name,
  line,
  children,
}: {
  picture: ReactNode
  name: string
  line: string
  children: ReactNode
}) {
  return (
    <li className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-4 gap-y-3 p-4 sm:col-span-full sm:grid-cols-subgrid sm:items-center">
      <span
        aria-hidden
        className="grid size-10 place-items-center text-brand-fg [&_svg]:size-6"
      >
        {picture}
      </span>
      <div className="flex flex-col gap-1">
        <Typography variant="label" as="h4">
          {name}
        </Typography>
        <p className="text-body-sm text-fg-muted">{line}</p>
      </div>
      <div className="col-start-2 justify-self-start sm:col-start-3 sm:grid sm:justify-self-stretch">
        {children}
      </div>
    </li>
  )
}
