import type { Meta, StoryObj } from '@storybook/react-vite'

import { CurrencyBadge } from './CurrencyBadge'

const meta = {
  title: 'Components/CurrencyBadge',
  component: CurrencyBadge,
  parameters: { layout: 'centered' },
  args: { code: 'USD', symbol: '$' },
  argTypes: {
    kind: {
      control: 'inline-radio',
      options: ['fiat', 'stablecoin', 'equity'],
    },
    size: { control: 'inline-radio', options: ['sm', 'md'] },
  },
} satisfies Meta<typeof CurrencyBadge>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Kinds: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <CurrencyBadge code="USD" symbol="$" kind="fiat" />
      <CurrencyBadge code="ACUSD" kind="stablecoin" />
      <CurrencyBadge code="ACME" kind="equity" />
    </div>
  ),
}

export const Sizes: Story = {
  render: () => (
    <div className="flex items-center gap-2">
      <CurrencyBadge code="USD" symbol="$" size="sm" />
      <CurrencyBadge code="USD" symbol="$" size="md" />
    </div>
  ),
}

export const DefaultMark: Story = {
  name: 'Mark from the first letter',
  args: { code: 'NOVA', symbol: undefined, kind: 'equity' },
}
