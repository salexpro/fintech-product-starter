import type { Meta, StoryObj } from '@storybook/react-vite'

import { Card } from '../Card'
import { Timeline, TIMELINE_TONES, type TimelineStep } from './Timeline'

const deposit: TimelineStep[] = [
  {
    id: 'requested',
    title: 'Deposit requested',
    description: '250.00 USD from your bank account.',
    at: '2026-03-01T10:00:00.000Z',
    tone: 'done',
  },
  {
    id: 'received',
    title: 'Received by the bank',
    at: '2026-03-01T10:00:20.000Z',
    tone: 'done',
  },
  {
    id: 'settling',
    title: 'Settling',
    description: 'This usually takes a few minutes.',
    tone: 'current',
  },
  { id: 'available', title: 'Available in your balance', tone: 'upcoming' },
]

const meta = {
  title: 'Components/Timeline',
  component: Timeline,
  // One zone for every story, so the snapshots do not depend on where
  // they are taken
  args: { steps: deposit, timeZone: 'UTC', 'aria-label': 'Deposit progress' },
  decorators: [
    (Story) => (
      <Card className="max-w-md">
        <Story />
      </Card>
    ),
  ],
} satisfies Meta<typeof Timeline>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const AllTones: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
  args: {
    'aria-label': 'Every tone',
    steps: TIMELINE_TONES.map((tone) => ({
      id: tone,
      title: {
        done: 'Done',
        current: 'Under way',
        upcoming: 'Still to come',
        failed: 'Did not go through',
        attention: 'Waiting for someone',
      }[tone],
      description: `A step with the tone "${tone}".`,
      tone,
    })),
  },
}

/** The last step ended badly. Nothing after it is shown as still to come. */
export const Failed: Story = {
  args: {
    'aria-label': 'Withdrawal progress',
    steps: [
      {
        id: 'requested',
        title: 'Withdrawal requested',
        at: '2026-03-01T10:00:00.000Z',
        tone: 'done',
      },
      {
        id: 'sent',
        title: 'Sent to the bank',
        at: '2026-03-01T10:00:20.000Z',
        tone: 'done',
      },
      {
        id: 'returned',
        title: 'Returned by the bank',
        description:
          'The money is back in your balance. Check the account details and try again.',
        at: '2026-03-02T08:30:00.000Z',
        tone: 'failed',
      },
    ],
  },
}

/** A step that waits for a person. */
export const NeedsAttention: Story = {
  args: {
    'aria-label': 'Withdrawal progress',
    steps: [
      {
        id: 'requested',
        title: 'Withdrawal requested',
        at: '2026-03-01T10:00:00.000Z',
        tone: 'done',
      },
      {
        id: 'review',
        title: 'In review',
        description:
          'We are taking a closer look. You do not need to do anything.',
        at: '2026-03-01T10:00:05.000Z',
        tone: 'attention',
      },
      { id: 'sent', title: 'Sent to the bank', tone: 'upcoming' },
      { id: 'arrived', title: 'Arrived', tone: 'upcoming' },
    ],
  },
}

export const WithoutTimes: Story = {
  args: {
    steps: deposit.map(({ id, title, description, tone }) => ({
      id,
      title,
      description,
      tone,
    })),
  },
}

export const SingleStep: Story = {
  args: {
    steps: [deposit[0]],
  },
}

/** Titles and descriptions wrap. The marks stay at the first line. */
export const LongText: Story = {
  args: {
    steps: [
      {
        id: 'one',
        title:
          'A title that is long enough to run over the edge of a narrow card and on to a second line',
        description:
          'And a description that goes on for a while, to show that the line between the marks follows the height of the text next to it and does not stop short.',
        at: '2026-03-01T10:00:00.000Z',
        tone: 'done',
      },
      { id: 'two', title: 'Then a short one', tone: 'current' },
    ],
  },
}

/**
 * In a column 320 pixels wide, the width of a small phone. A chain
 * address and a title with no place to break wrap inside it instead of
 * widening it.
 */
export const LongWordsOnAPhone: Story = {
  decorators: [
    (Story) => (
      <div className="w-[320px]">
        <Story />
      </div>
    ),
  ],
  args: {
    'aria-label': 'Withdrawal progress',
    steps: [
      {
        id: 'sent',
        title: `Withdrawal${'0123456789'.repeat(7)}`,
        description: `Sent to 0x${'a1b2c3d4e5'.repeat(4)}`,
        at: '2026-03-01T10:00:00.000Z',
        tone: 'done',
      },
      { id: 'confirmed', title: 'Confirmed on chain', tone: 'current' },
    ],
  },
}

/** Times in another language and zone. */
export const AnotherLocale: Story = {
  args: { locale: 'pt-PT', timeZone: 'Europe/Lisbon' },
}
