import type { Meta, StoryObj } from '@storybook/react-vite'

import { formatAmount } from '../lib/amount'
import { BarChart, type BarChartBar } from './BarChart'

const DAYS = 28
/** Whole dollars for each day, in and out, the same on every machine. */
const moved = Array.from({ length: DAYS }, (_, day) => ({
  up: day % 7 > 4 ? 0 : 1_200 + ((day * 2_311) % 5_300),
  down: day % 7 > 4 ? 0 : 300 + ((day * 1_709) % 3_100),
}))

const dollars = (value: number) =>
  `$${formatAmount(value.toString(), { minDecimals: 2 })?.digits ?? value}`

const dayName = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
const shortDay = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

const barsOf = (days: readonly { up: number; down: number }[]) =>
  days.map(({ up, down }, index): BarChartBar => {
    const at = new Date(Date.UTC(2026, 2, 3 + index))
    return {
      id: at.toISOString(),
      up,
      down,
      reading: {
        label: dayName.format(at),
        up: dollars(up),
        down: dollars(down),
      },
      tick: index % 7 === 0 ? shortDay.format(at) : undefined,
    }
  })

const sumOf = (
  days: readonly { up: number; down: number }[],
  side: 'up' | 'down'
) => dollars(days.reduce((sum, day) => sum + day[side], 0))

const argsFor = (days: readonly { up: number; down: number }[]) => ({
  bars: barsOf(days),
  summary: {
    label: `Last ${days.length} days`,
    up: sumOf(days, 'up'),
    down: sumOf(days, 'down'),
  },
})

const meta = {
  title: 'Components/BarChart',
  component: BarChart,
  args: {
    ...argsFor(moved),
    names: { up: 'In', down: 'Out' },
    label: 'Money in and out on each of the last 28 days',
    barName: 'Day',
    formatTick: (value) => (value === 0 ? '$0' : `$${value / 1000}K`),
  },
  decorators: [
    (Story) => (
      <div className="max-w-2xl rounded-card bg-surface p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof BarChart>

export default meta
type Story = StoryObj<typeof meta>

/**
 * Move the pointer over it, or press Tab and then the arrow keys. The line
 * above the bars has the values.
 */
export const Default: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
}

/** One day is being read, here with the keyboard. */
export const Reading: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.tab()
    await canvas.findByRole('slider')
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}')
  },
}

/** A side without bars takes no room. */
export const OneSide: Story = {
  args: argsFor(moved.map(({ up }) => ({ up, down: 0 }))),
}

/** A small amount next to a large one is still there to see. */
export const OneLargeDay: Story = {
  args: argsFor(
    moved.map((day, index) => (index === 16 ? { up: 240_000, down: 80 } : day))
  ),
}

/** Nothing moved: only the line. */
export const NothingMoved: Story = {
  args: argsFor(moved.map(() => ({ up: 0, down: 0 }))),
}

/** On a phone, with two weeks of days. */
export const OnAPhone: Story = {
  args: argsFor(moved.slice(0, 14)),
  parameters: { percy: { widths: [375] } },
  globals: { viewport: { value: 'smallMobile', isRotated: false } },
}
