import type { Meta, StoryObj } from '@storybook/react-vite'

import { InfoList, InfoRow } from '../InfoRow'
import { AmountDisplay } from './AmountDisplay'

const meta = {
  title: 'Components/AmountDisplay',
  component: AmountDisplay,
  parameters: { layout: 'centered' },
  args: { value: '1234567.5', symbol: '$', size: 'lg' },
  argTypes: {
    size: { control: 'inline-radio', options: ['sm', 'md', 'lg', 'xl'] },
    sign: { control: 'inline-radio', options: ['negative', 'always', 'never'] },
  },
} satisfies Meta<typeof AmountDisplay>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Signs: Story = {
  render: () => (
    <div className="flex flex-col items-end gap-2">
      <AmountDisplay value="173.50" symbol="$" />
      <AmountDisplay value="-173.50" symbol="$" />
      <AmountDisplay value="173.50" symbol="$" sign="always" />
      <AmountDisplay value="-0.00" symbol="$" />
    </div>
  ),
}

export const Colored: Story = {
  name: 'Gains and losses',
  render: () => (
    <div className="flex flex-col items-end gap-2">
      <AmountDisplay value="418734.87" symbol="$" sign="always" colored />
      <AmountDisplay value="-173.50" symbol="$" colored />
      <AmountDisplay value="0" symbol="$" sign="always" colored />
    </div>
  ),
}

export const WithCode: Story = {
  name: 'Assets without a symbol',
  render: () => (
    <div className="flex flex-col items-end gap-2">
      <AmountDisplay value="1.500000" currency="ACUSD" />
      <AmountDisplay value="1.234567" currency="ACUSD" />
      <AmountDisplay value="-480.000000" currency="ACUSD" />
      <AmountDisplay value="2.500000" currency="ACME" minDecimals={0} />
    </div>
  ),
}

export const Rounded: Story = {
  name: 'Fewer decimals',
  render: () => (
    <div className="flex flex-col items-end gap-2">
      <AmountDisplay value="1.005000" currency="ACUSD" maxDecimals={2} />
      <AmountDisplay value="-0.001000" currency="ACUSD" maxDecimals={2} />
    </div>
  ),
}

export const Compact: Story = {
  render: () => (
    <div className="flex flex-col items-end gap-2">
      <AmountDisplay value="487.00" symbol="$" compact />
      <AmountDisplay value="22344.63" symbol="$" compact />
      <AmountDisplay value="-43945.48" symbol="$" compact colored />
      <AmountDisplay value="1200000" symbol="$" compact />
    </div>
  ),
}

export const LargeValue: Story = {
  name: 'Past the float range',
  args: {
    value: '123456789012345678901234.567891',
    symbol: undefined,
    currency: 'ACUSD',
    size: 'md',
  },
}

export const Sizes: Story = {
  render: () => (
    <div className="flex flex-col items-end gap-2">
      <AmountDisplay value="1250.00" symbol="$" size="sm" />
      <AmountDisplay value="1250.00" symbol="$" size="md" />
      <AmountDisplay value="1250.00" symbol="$" size="lg" />
      <AmountDisplay value="1250.00" symbol="$" size="xl" />
    </div>
  ),
}

export const InAList: Story = {
  name: 'In a details list',
  render: () => (
    <InfoList className="w-72">
      <InfoRow
        label="Deposit"
        value={
          <AmountDisplay value="1200.00" symbol="$" sign="always" colored />
        }
        numeric
      />
      <InfoRow
        label="Withdrawal"
        value={<AmountDisplay value="-250.00" symbol="$" />}
        numeric
      />
      <InfoRow
        label="Balance"
        value={<AmountDisplay value="950.00" symbol="$" />}
        numeric
        emphasis
      />
    </InfoList>
  ),
}
