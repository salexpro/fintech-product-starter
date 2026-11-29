import type { ReactNode } from 'react'
import {
  ArrowUpRight,
  BookCheck,
  Boxes,
  Fingerprint,
  KeyRound,
  Layers,
  ListChecks,
  Palette,
  Repeat,
  ScrollText,
  ShieldCheck,
  ShieldHalf,
  TestTubes,
  UserRoundCheck,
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
import { getMeta } from '~lib/metadata'
import { siteConfig } from '~lib/site'

export const metadata = getMeta({ path: '/' })

interface Feature {
  icon: ReactNode
  title: string
  body: string
}

const today: Feature[] = [
  {
    icon: <Layers />,
    title: 'Next.js 16 and React 19',
    body: 'App Router with Turbopack, TypeScript 6 and a pnpm workspace with a version catalog.',
  },
  {
    icon: <Palette />,
    title: 'Design tokens and a UI kit',
    body: 'Light and dark themes, an accessible component kit, and a Storybook story for every state.',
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
    body: 'ESLint, type checks, Vitest and a production build on every change, plus visual snapshots.',
  },
  {
    icon: <Boxes />,
    title: 'Supply-chain guards',
    body: 'New package versions wait 7 days, install scripts need approval, and a leak scan runs before every push.',
  },
]

const next: Feature[] = [
  {
    icon: <BookCheck />,
    title: 'Double-entry ledger',
    body: 'Every balance change is a balanced journal, and Postgres keeps customer balances from going below zero.',
  },
  {
    icon: <Repeat />,
    title: 'Idempotent money movement',
    body: 'A key from the client, a server record, a unique index and a ledger hash, so a retry or a double click moves money once.',
  },
  {
    icon: <Fingerprint />,
    title: 'Step-up verification',
    body: 'Withdrawals and security changes ask for a fresh code or passkey, with short-lived grants kept on the server.',
  },
  {
    icon: <ShieldHalf />,
    title: 'Compliance holds',
    body: 'Identity checks and screening can hold a transfer. The customer sees it as processing until a reviewer decides.',
  },
  {
    icon: <ListChecks />,
    title: 'Ops console',
    body: 'Review queues, transfer timelines with their journal postings, and an audit log that cannot be edited.',
  },
  {
    icon: <UserRoundCheck />,
    title: 'A demo you can try',
    body: `${siteConfig.brand}, a sample money app with cash, a test stablecoin and simulated stocks, all on mock providers.`,
  },
]

function FeatureGrid({
  items,
  comingSoon = false,
}: {
  items: Feature[]
  comingSoon?: boolean
}) {
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
          </Card>
        </li>
      ))}
    </ul>
  )
}

function ActivityPreview() {
  const minus = '−'
  return (
    <Card className="w-full max-w-md" padding="md">
      <CardHeader>
        <CardTitle>Recent activity</CardTitle>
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
        />
      </InfoList>
    </Card>
  )
}

export default function HomePage() {
  return (
    <>
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-[1.2fr_1fr]">
        <div className="flex flex-col items-start gap-6">
          <Badge tone="brand">Work in progress: v0.1</Badge>
          <Typography variant="display" className="max-w-2xl text-balance">
            A Next.js starter for fintech products
          </Typography>
          <Typography variant="body-lg" tone="muted" className="max-w-xl">
            With money movement, compliance and security worked out from the
            first commit. It is being rebuilt in the open: the foundation is
            here, and the money core, auth and flows land next.
          </Typography>
          <div className="flex flex-wrap gap-3">
            <Button asChild size="lg">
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
            The foundation every later feature builds on.
          </Typography>
        </div>
        <FeatureGrid items={today} />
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
            The hard parts of a money product, each with tests, docs and a
            screen to try it on.
          </Typography>
        </div>
        <FeatureGrid items={next} comingSoon />
      </section>

      <section className="mx-auto max-w-6xl px-4 pt-8 pb-24 sm:px-6">
        <Card
          variant="muted"
          className="items-start gap-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex flex-col gap-1">
            <Typography variant="h3" as="h2">
              Follow the rebuild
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
