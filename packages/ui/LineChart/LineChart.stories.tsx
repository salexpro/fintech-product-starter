import type { Meta, StoryObj } from '@storybook/react-vite'

import { ContentState } from '../ContentState'
import { formatAmount } from '../lib/amount'
import { LineChart, type ChartPoint, type TimeTick } from './LineChart'

const HOUR = 60 * 60 * 1000
const END = Date.UTC(2026, 2, 30, 14)

/** Whole cents that go up and down again, the same on every machine. */
const wave = (step: number, period: number, height: number) => {
  const along = step % period
  const up = along * 2 <= period ? along : period - along
  return Math.round((2 * up * height) / period)
}

/** Points an hour apart that end at one moment. */
const hourly = (count: number, centsAt: (step: number) => number) =>
  Array.from({ length: count }, (_, step): ChartPoint => ({
    at: new Date(END - (count - 1 - step) * HOUR).toISOString(),
    value: (centsAt(step) / 100).toFixed(2),
  }))

/** One share over a week. */
const price = hourly(
  168,
  (step) =>
    12_610 + wave(step, 97, 310) + wave(step + 9, 31, 120) + wave(step, 7, 38)
)

/** An account: two deposits come in, and prices move the rest. */
const total = hourly(
  180,
  (step) =>
    (step < 40 ? 250_000 : step < 118 ? 450_000 : 900_000) +
    wave(step, 73, 14_000) +
    wave(step + 5, 17, 3_500)
)

/** What prices did to it, which can be below zero. */
const result = hourly(
  120,
  (step) => 9_000 - wave(step, 130, 31_000) + wave(step, 23, 5_200)
)

const level = hourly(90, () => 125_000)

const dollars = (value: string) => {
  const amount = formatAmount(value, { minDecimals: 2, maxDecimals: 2 })
  return amount ? `${amount.sign < 0 ? '−' : ''}$${amount.digits}` : value
}

// In UTC, so a picture of a story is the same everywhere. An app leaves
// the zone out, and the browser takes that of the person who reads.
const inUtc = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat('en-US', {
    ...options,
    timeZone: 'UTC',
  })
  return (at: Date) => format.format(at)
}
const dayOnly = inUtc({ month: 'short', day: 'numeric' })
const dayAndTime = inUtc({
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/** A label at each midnight. A phone leaves every other one out. */
function midnights(from: Date, to: Date): TimeTick[] {
  const ticks: TimeTick[] = []
  const at = new Date(from)
  at.setUTCHours(24, 0, 0, 0)
  while (at < to) {
    ticks.push({
      at: new Date(at),
      label: dayOnly(at),
      isMinor: ticks.length % 2 === 1,
    })
    at.setUTCDate(at.getUTCDate() + 1)
  }
  return ticks
}

const meta = {
  title: 'Components/LineChart',
  component: LineChart,
  args: {
    points: price,
    label: 'Price of ACME, past week',
    formatValue: dollars,
    formatTime: dayAndTime,
    timeTicks: midnights,
  },
  argTypes: {
    tone: {
      control: 'inline-radio',
      options: ['brand', 'positive', 'negative'],
    },
  },
  decorators: [
    (Story) => (
      <div className="max-w-3xl rounded-card bg-surface p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof LineChart>

export default meta
type Story = StoryObj<typeof meta>

/**
 * Move the pointer over it, or press Tab and then the arrow keys, Page Up
 * and Page Down, Home and End.
 */
export const Default: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
}

export const Positive: Story = { args: { tone: 'positive' } }

export const Negative: Story = {
  args: {
    tone: 'negative',
    points: price.map(({ at }, index) => ({
      at,
      value: price[price.length - 1 - index].value,
    })),
  },
}

/** A point is being read, here with the keyboard. */
export const Reading: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.tab()
    await canvas.findByRole('slider')
    await userEvent.keyboard('{PageDown}{PageDown}{PageDown}{PageDown}')
  },
}

/** Money that came in is a step. The marks say whole thousands. */
export const TotalOfAnAccount: Story = {
  args: {
    points: total,
    label: 'Your total, past week',
    formatTick: (value) => `$${value.replace(/000$/, 'K')}`,
  },
}

/** Values can go below zero. The caller writes the sign. */
export const BelowZero: Story = {
  args: { points: result, label: 'Result, past 5 days', tone: 'negative' },
}

/** A value that never moves runs through the middle, with one mark. */
export const FlatLine: Story = {
  args: { points: level, label: 'Your total, past 4 days' },
}

/** The first minute of an account: a level line up to now. */
export const OneValue: Story = {
  args: { points: level.slice(-1), label: 'Your total, today' },
}

/**
 * Without a value the chart draws nothing. Say why in its place, at the
 * same height.
 */
export const NoValue: Story = {
  args: { points: [] },
  render: (args) => (
    <ContentState
      status={args.points.length === 0 ? 'empty' : 'ready'}
      minHeight="16rem"
      empty={{
        title: 'Nothing here yet',
        description: 'Your total shows here once money has come in.',
      }}
    >
      <LineChart {...args} />
    </ContentState>
  ),
}

/** Another range is being loaded: the line stays, and steps back. */
export const Loading: Story = { args: { loading: true } }

/** On a phone every other day has a label. */
export const OnAPhone: Story = {
  args: { plotClassName: 'h-44' },
  parameters: { percy: { widths: [375] } },
  globals: { viewport: { value: 'smallMobile', isRotated: false } },
}
