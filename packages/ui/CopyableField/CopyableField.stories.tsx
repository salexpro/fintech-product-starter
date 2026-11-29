import type { Meta, StoryObj } from '@storybook/react-vite'

import { CopyableField } from './CopyableField'

const meta = {
  title: 'Components/CopyableField',
  component: CopyableField,
  args: {
    label: 'Account number',
    value: '000123456789',
    mono: true,
  },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof CopyableField>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const WithHint: Story = {
  args: {
    label: 'Reference',
    value: 'TRF-7Q2K-91XD',
    hint: 'Add this reference to the bank transfer so we can match it.',
  },
}

export const LongValue: Story = {
  args: {
    label: 'Deposit address',
    value: '0x52908400098527886E0F7030069857D2E4169EE7',
  },
}
