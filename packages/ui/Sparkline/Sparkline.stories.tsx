import type { Meta, StoryObj } from '@storybook/react-vite'

import { AmountDisplay } from '../AmountDisplay'
import { AssetMark } from '../AssetMark'
import { Sparkline } from './Sparkline'

/** A value for each hour of one day. */
const hourly = (values: readonly number[]) =>
  values.map((cents, hour) => ({
    at: new Date(Date.UTC(2026, 2, 30, hour)).toISOString(),
    value: (cents / 100).toFixed(2),
  }))

const up = hourly([
  1840, 1846, 1838, 1851, 1862, 1858, 1866, 1871, 1864, 1879, 1888, 1902,
])
const down = hourly([
  4660, 4671, 4652, 4640, 4648, 4622, 4610, 4619, 4596, 4588, 4571, 4574,
])
const level = hourly([12_840, 12_840, 12_840])

const meta = {
  title: 'Components/Sparkline',
  component: Sparkline,
  args: { points: up },
  argTypes: {
    tone: {
      control: 'inline-radio',
      options: ['brand', 'positive', 'negative'],
    },
  },
} satisfies Meta<typeof Sparkline>

export default meta
type Story = StoryObj<typeof meta>

/** The dashed line is where the value started. */
export const Default: Story = {}

const shares = [
  { code: 'ORBT', name: 'Orbit Freight Lines', points: up, change: '0.62' },
  { code: 'NOVA', name: 'Nova Grid Power', points: down, change: '-0.86' },
  { code: 'ACME', name: 'Acme Robotics', points: level, change: '0.00' },
]

/**
 * In a list. The line is hidden from a screen reader and its colour says
 * nothing alone: the change stands next to it, with its sign.
 */
export const InAList: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
  render: () => (
    <ul className="flex max-w-md flex-col gap-4 rounded-card bg-surface p-6">
      {shares.map(({ code, name, points, change }) => (
        <li key={code} className="flex items-center gap-3">
          <AssetMark code={code} kind="equity" />
          <span className="flex-1 text-label text-fg">{name}</span>
          <Sparkline
            points={points}
            tone={
              change.startsWith('-')
                ? 'negative'
                : change === '0.00'
                  ? 'brand'
                  : 'positive'
            }
          />
          <AmountDisplay
            value={change}
            symbol="$"
            sign="always"
            colored
            className="w-16 text-right"
          />
        </li>
      ))}
    </ul>
  ),
}

/** A value that never moved, and one that has only just begun. */
export const FlatLine: Story = { args: { points: level } }
export const OneValue: Story = { args: { points: level.slice(0, 1) } }

/** It keeps its place in the row, so nothing moves when the values come. */
export const NoValue: Story = { args: { points: [] } }
