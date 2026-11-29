import type { Meta, StoryObj } from '@storybook/react-vite'

import { InfoList, InfoRow } from './InfoRow'

const meta = {
  title: 'Components/InfoRow',
  component: InfoRow,
  args: { label: 'Fee', value: '0.00 USD' },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof InfoRow>

export default meta
type Story = StoryObj<typeof meta>

export const Single: Story = {
  render: (args) => (
    <InfoList>
      <InfoRow {...args} />
    </InfoList>
  ),
}

export const TransferSummary: Story = {
  render: () => (
    <InfoList>
      <InfoRow label="You send" value="250.00 USD" numeric />
      <InfoRow label="Fee" value="0.00 USD" numeric />
      <InfoRow label="Arrives" value="Wed, 3 Dec" />
      <InfoRow
        label="Reference"
        value={<span className="font-mono">TRF-7Q2K-91XD</span>}
      />
      <InfoRow label="Total" value="250.00 USD" numeric emphasis />
    </InfoList>
  ),
}
