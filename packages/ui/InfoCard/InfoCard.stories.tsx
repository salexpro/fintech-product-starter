import type { Meta, StoryObj } from '@storybook/react-vite'

import { Button } from '../Button'
import { InfoCard } from './InfoCard'

const meta = {
  title: 'Components/InfoCard',
  component: InfoCard,
  args: {
    title: 'Transfers take 1 to 3 business days',
    children: 'Money sent after 4 pm Eastern starts the next business day.',
  },
  argTypes: {
    tone: {
      control: 'select',
      options: ['neutral', 'info', 'success', 'warning', 'danger'],
    },
  },
  decorators: [
    (Story) => (
      <div className="max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof InfoCard>

export default meta
type Story = StoryObj<typeof meta>

export const Info: Story = {}

export const Tones: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [
        { suffix: ' (light)', globals: { theme: 'light' } },
      ],
    },
  },
  render: () => (
    <div className="flex flex-col gap-3">
      <InfoCard tone="neutral" title="Neutral">
        Background detail that does not need attention.
      </InfoCard>
      <InfoCard tone="info" title="Info">
        Something worth knowing before you continue.
      </InfoCard>
      <InfoCard tone="success" title="Identity verified">
        You can now add money and trade.
      </InfoCard>
      <InfoCard tone="warning" title="Withdrawal on hold">
        Our team is reviewing it. Most reviews finish within one business day.
      </InfoCard>
      <InfoCard tone="danger" title="Transfer returned">
        Your bank returned this deposit. No money left your account.
      </InfoCard>
    </div>
  ),
}

export const WithAction: Story = {
  args: {
    tone: 'warning',
    title: 'Verify your identity',
    children: 'You need to verify your identity before you can withdraw.',
    action: <Button size="sm">Start</Button>,
  },
}

export const WithoutTitle: Story = {
  args: { title: undefined, tone: 'neutral' },
}
