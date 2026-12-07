import Link from 'next/link'
import type { ReactNode } from 'react'
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  BookCheck,
  Boxes,
  Braces,
  Building2,
  Coins,
  Database,
  FileClock,
  FileJson2,
  Fingerprint,
  Gauge,
  IdCard,
  KeyRound,
  Landmark,
  Layers,
  ListChecks,
  LogIn,
  Palette,
  Repeat,
  ScrollText,
  Send,
  ShieldCheck,
  ShieldHalf,
  TestTubes,
  UserRoundCheck,
  UsersRound,
  Webhook,
} from 'lucide-react'

import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  InfoList,
  InfoRow,
  StatusPill,
  Typography,
} from '@acme/ui'
import { DEMO_PATH } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { siteConfig } from '~lib/site'
import { demoMode } from '~server/demo/mode'

export const metadata = getMeta({ path: '/' })

interface Feature {
  icon: ReactNode
  title: string
  body: string
  /** A place to see it, opened in a new tab. */
  link?: { href: string; label: string }
}

const foundation: Feature[] = [
  {
    icon: <Layers />,
    title: 'Next.js 16 and React 19',
    body: 'App Router with Turbopack, TypeScript 6 and a pnpm workspace with a version catalog.',
  },
  {
    icon: <Palette />,
    title: 'Design tokens and a UI kit',
    body: 'Light and dark themes, an accessible component kit, and a Storybook story for every state.',
    link: { href: siteConfig.storybookUrl, label: 'Component library' },
  },
  {
    icon: <ShieldCheck />,
    title: 'Security headers',
    body: 'HSTS, a strict referrer and permissions policy, no framing, and a report-only Content Security Policy.',
  },
  {
    icon: <KeyRound />,
    title: 'Environment checks at boot',
    body: 'Settings are validated when the server starts, and production refuses to run with placeholder values.',
  },
  {
    icon: <TestTubes />,
    title: 'Tests and CI',
    body: 'ESLint, type checks, unit tests, integration tests against a real Postgres and a production build on every change.',
  },
  {
    icon: <Boxes />,
    title: 'Supply-chain guards',
    body: 'New package versions wait 7 days, install scripts need approval, and a leak scan runs before every push.',
  },
]

const moneyCore: Feature[] = [
  {
    icon: <Coins />,
    title: 'Exact money',
    body: 'Amounts are whole minor units from the form field to the database. No floats, and one rounding rule for trades.',
  },
  {
    icon: <BookCheck />,
    title: 'Double-entry ledger',
    body: 'Every balance change is a balanced journal, and Postgres keeps customer balances from going below zero.',
  },
  {
    icon: <Repeat />,
    title: 'Idempotent writes',
    body: 'A key from the client, a record on the server and a hash in the ledger, so a retry or a double click runs the work once.',
  },
  {
    icon: <Send />,
    title: 'Transactional outbox',
    body: 'Follow-up work is saved with the change that causes it, then handled once and in order, with retries and an emergency stop.',
  },
  {
    icon: <FileClock />,
    title: 'Audit log',
    body: 'Who did what and what changed, in a table that rejects edits and deletes. Secrets are removed before a row is written.',
  },
  {
    icon: <ArrowLeftRight />,
    title: 'Amount fields',
    body: 'An input and a display that group digits as text, cut extra decimals and show losses with a true minus sign.',
    link: { href: siteConfig.storybookUrl, label: 'Component library' },
  },
]

const authAndApi: Feature[] = [
  {
    icon: <LogIn />,
    title: 'Sign-in behind an adapter',
    body: 'Email, password and an authenticator app, on Better Auth by default. Auth0 and Clerk plug in behind the same interface.',
  },
  {
    icon: <Fingerprint />,
    title: 'Step-up verification',
    body: 'Sensitive actions ask for a fresh code. The grant lives on the server, covers one scope and is spent with the write it unlocks.',
    link: { href: siteConfig.storybookUrl, label: 'Component library' },
  },
  {
    icon: <UsersRound />,
    title: 'Roles and permissions',
    body: 'Four roles and a permission matrix, checked on the server for every route. A test calls every route as every role.',
  },
  {
    icon: <Braces />,
    title: 'One contract per route',
    body: 'Each route declares its schemas, permission, step-up scope, idempotency and rate limit. One function enforces them in one order.',
  },
  {
    icon: <FileJson2 />,
    title: 'OpenAPI and a typed client',
    body: 'The API document and the client types are generated from the contracts. The build fails when they fall behind.',
  },
  {
    icon: <Gauge />,
    title: 'Errors and limits',
    body: 'Errors are problem documents with stable codes and field errors. Requests are counted per caller in Postgres.',
  },
]

const product: Feature[] = [
  {
    icon: <IdCard />,
    title: 'Onboarding',
    body: 'Identity checks with a state the customer can follow, on a mock provider that can be swapped for a real one.',
  },
  {
    icon: <Landmark />,
    title: 'Money flows',
    body: 'Deposits, withdrawals, conversion to a test stablecoin and share orders, each with a pending state you can see.',
  },
  {
    icon: <ShieldHalf />,
    title: 'Compliance holds',
    body: 'Screening can hold a withdrawal. The customer sees it as in review until a reviewer decides.',
  },
  {
    icon: <ListChecks />,
    title: 'Ops console',
    body: 'Review queues and transfer timelines, with the journal postings and the audit trail behind each one.',
  },
  {
    icon: <UserRoundCheck />,
    title: 'A demo you can try',
    body: `${siteConfig.brand}, a sample money app with cash, a test stablecoin and simulated stocks, all on mock providers.`,
  },
]

const next: Feature[] = [
  {
    icon: <Webhook />,
    title: 'Webhooks and API keys',
    body: 'Signed outbound webhooks, and API keys that are shown once and rotated behind step-up.',
  },
  {
    icon: <Building2 />,
    title: 'Business onboarding',
    body: 'Onboarding for companies and the people behind them. Today only people can apply.',
  },
  {
    icon: <Database />,
    title: 'A TigerBeetle ledger store',
    body: 'The same journals on a ledger database built for volume, for a product whose business is moving money.',
  },
]

function FeatureGrid({
  items,
  comingSoon = false,
  labelledBy,
}: {
  items: Feature[]
  comingSoon?: boolean
  /** Id of the heading that names this list. */
  labelledBy: string
}) {
  return (
    <ul
      aria-labelledby={labelledBy}
      className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
    >
      {items.map((item) => (
        <li key={item.title}>
          <Card className="h-full" padding="md">
            <CardHeader className="gap-3">
              <div className="flex items-center justify-between gap-3">
                <span
                  aria-hidden
                  className="grid size-10 place-items-center rounded-control bg-brand-subtle text-brand-fg [&_svg]:size-5"
                >
                  {item.icon}
                </span>
                {comingSoon && <Badge tone="accent">Coming soon</Badge>}
              </div>
              <CardTitle>{item.title}</CardTitle>
              <CardDescription>{item.body}</CardDescription>
            </CardHeader>
            {item.link && (
              <a
                href={item.link.href}
                target="_blank"
                rel="noreferrer"
                className="mt-auto inline-flex items-center gap-1 self-start rounded-sm text-label text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4"
              >
                {item.link.label}
                <ArrowUpRight aria-hidden />
              </a>
            )}
          </Card>
        </li>
      ))}
    </ul>
  )
}

/**
 * A row of the card keeps its amount whole, the currency on the same
 * line, at the width it needs: on a narrow phone the description beside
 * it wraps instead.
 */
const AMOUNT_ROW = '[&>dd]:shrink-0 [&>dd]:whitespace-nowrap'

function ActivityPreview() {
  const minus = '−'
  return (
    <Card className="w-full max-w-md" padding="md">
      <CardHeader>
        <CardTitle as="h2">Recent activity</CardTitle>
        <CardDescription>
          Each line shows what the server knows, never more.
        </CardDescription>
      </CardHeader>
      <InfoList>
        <InfoRow
          label={
            <span className="flex flex-col items-start gap-1">
              <span className="text-fg">Deposit from checking</span>
              <StatusPill status="settled" />
            </span>
          }
          value={<span className="text-positive">+1,200.00 USD</span>}
          numeric
          className={AMOUNT_ROW}
        />
        <InfoRow
          label={
            <span className="flex flex-col items-start gap-1">
              <span className="text-fg">Withdrawal to savings</span>
              <StatusPill status="processing" />
            </span>
          }
          value={`${minus}250.00 USD`}
          numeric
          className={AMOUNT_ROW}
        />
        <InfoRow
          label={
            <span className="flex flex-col items-start gap-1">
              <span className="text-fg">Withdrawal to a new address</span>
              <StatusPill status="held" />
            </span>
          }
          value={`${minus}480.00 ACUSD`}
          numeric
          className={AMOUNT_ROW}
        />
      </InfoList>
    </Card>
  )
}

export default function HomePage() {
  // The public demo leads with a way in. Prerendered, so the setting is
  // read at build time, as for the banner.
  const demo = demoMode()
  return (
    <>
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-[1.2fr_1fr]">
        <div className="flex flex-col items-start gap-6">
          <Badge tone="brand">
            Version {siteConfig.version.replace(/\.\d+$/, '')}
          </Badge>
          <Typography variant="display" className="max-w-2xl text-balance">
            A Next.js starter for fintech products
          </Typography>
          <Typography variant="body-lg" tone="muted" className="max-w-xl">
            With money movement, compliance and security worked out from the
            first commit: onboarding, deposits, withdrawals, orders and
            conversions on a double-entry ledger, compliance holds and an ops
            console, on simulated providers until you plug in real ones.
          </Typography>
          <div className="flex flex-wrap gap-3">
            {demo && (
              <Button asChild size="lg">
                <Link href={DEMO_PATH}>
                  Try the demo
                  <ArrowRight aria-hidden />
                </Link>
              </Button>
            )}
            <Button asChild size="lg" variant={demo ? 'outline' : undefined}>
              <a href={siteConfig.repoUrl} target="_blank" rel="noreferrer">
                View on GitHub
                <ArrowUpRight aria-hidden />
              </a>
            </Button>
            <Button asChild size="lg" variant="outline">
              <a href="#next">See what is coming</a>
            </Button>
          </div>
          <Typography variant="body-sm" tone="subtle">
            MIT licensed. Clone it, rename {siteConfig.brand} and build your
            product on it.
          </Typography>
        </div>
        <div className="flex justify-center lg:justify-end">
          <ActivityPreview />
        </div>
      </section>

      <section
        id="today"
        aria-labelledby="today-title"
        className="mx-auto flex max-w-6xl scroll-mt-20 flex-col gap-8 px-4 py-16 sm:px-6"
      >
        <div className="flex max-w-2xl flex-col gap-3">
          <Typography id="today-title" variant="h2" as="h2">
            What works today
          </Typography>
          <Typography tone="muted">
            The product flows and the console, on sign-in, step-up and a typed
            API, and on the money core every flow runs on.
          </Typography>
        </div>
        <div className="flex flex-col gap-4">
          <Typography id="product-title" variant="h4" as="p" tone="muted">
            Product
          </Typography>
          <FeatureGrid items={product} labelledBy="product-title" />
        </div>
        <div className="flex flex-col gap-4">
          <Typography id="auth-api-title" variant="h4" as="p" tone="muted">
            Auth and API
          </Typography>
          <FeatureGrid items={authAndApi} labelledBy="auth-api-title" />
        </div>
        <div className="flex flex-col gap-4">
          <Typography id="money-core-title" variant="h4" as="p" tone="muted">
            Money core
          </Typography>
          <FeatureGrid items={moneyCore} labelledBy="money-core-title" />
        </div>
        <div className="flex flex-col gap-4">
          <Typography id="foundation-title" variant="h4" as="p" tone="muted">
            Foundation
          </Typography>
          <FeatureGrid items={foundation} labelledBy="foundation-title" />
        </div>
      </section>

      <section
        id="next"
        aria-labelledby="next-title"
        className="mx-auto flex max-w-6xl scroll-mt-20 flex-col gap-8 px-4 py-16 sm:px-6"
      >
        <div className="flex max-w-2xl flex-col gap-3">
          <Typography id="next-title" variant="h2" as="h2">
            What comes next
          </Typography>
          <Typography tone="muted">
            Not built yet. The README lists every gap, stated plainly.
          </Typography>
        </div>
        <FeatureGrid items={next} comingSoon labelledBy="next-title" />
      </section>

      <section className="mx-auto max-w-6xl px-4 pt-8 pb-24 sm:px-6">
        <Card
          variant="muted"
          className="items-start gap-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex flex-col gap-1">
            <Typography variant="h3" as="h2">
              Read how it was built
            </Typography>
            <Typography tone="muted">
              Every change lands as a small, reviewed commit with a clear
              message.
            </Typography>
          </div>
          <Button asChild variant="primary">
            <a href={siteConfig.repoUrl} target="_blank" rel="noreferrer">
              <ScrollText aria-hidden />
              Read the history
            </a>
          </Button>
        </Card>
      </section>
    </>
  )
}
