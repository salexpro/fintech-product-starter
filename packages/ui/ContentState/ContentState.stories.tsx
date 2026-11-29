import type { Meta, StoryObj } from '@storybook/react-vite'

import { Card } from '../Card'
import { InfoList, InfoRow } from '../InfoRow'
import { Skeleton } from '../Skeleton'
import { StatusPill } from '../StatusPill'
import { ContentState } from './ContentState'

const meta = {
  title: 'Components/ContentState',
  component: ContentState,
  args: { status: 'ready', minHeight: '10rem' },
  argTypes: {
    status: {
      control: 'inline-radio',
      options: ['loading', 'empty', 'error', 'ready'],
    },
  },
  decorators: [
    (Story) => (
      <Card className="max-w-md">
        <Story />
      </Card>
    ),
  ],
} satisfies Meta<typeof ContentState>

export default meta
type Story = StoryObj<typeof meta>

const Transfers = () => (
  <InfoList>
    <InfoRow
      label="Deposit from checking"
      value={<StatusPill status="settled" />}
    />
    <InfoRow label="Withdrawal" value={<StatusPill status="processing" />} />
    <InfoRow label="Deposit" value={<StatusPill status="held" />} />
  </InfoList>
)

/** Switch the status control: the card keeps its height in every state. */
export const Playground: Story = {
  render: (args) => (
    <ContentState
      {...args}
      empty={{
        title: 'No transfers yet',
        description: 'Money you add or withdraw shows up here.',
      }}
      error={{ onRetry: () => undefined }}
    >
      <Transfers />
    </ContentState>
  ),
}

export const Loading: Story = { args: { status: 'loading' } }

export const LoadingWithSkeleton: Story = {
  args: {
    status: 'loading',
    loading: (
      <div className="flex flex-col gap-3">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex justify-between gap-4">
            <Skeleton shape="text" className="w-40" />
            <Skeleton shape="text" className="w-20" />
          </div>
        ))}
      </div>
    ),
  },
}

export const Empty: Story = {
  args: {
    status: 'empty',
    empty: {
      title: 'No transfers yet',
      description: 'Money you add or withdraw shows up here.',
    },
  },
}

export const Error: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [
        { suffix: ' (light)', globals: { theme: 'light' } },
      ],
    },
  },
  args: {
    status: 'error',
    error: {
      title: 'Transfers did not load',
      description: 'Your money is safe. This only affects the list.',
      onRetry: () => undefined,
    },
  },
}

export const Ready: Story = {
  render: (args) => (
    <ContentState {...args}>
      <Transfers />
    </ContentState>
  ),
}
