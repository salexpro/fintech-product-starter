import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import { Field } from '../Field'
import { compareDecimals } from '../lib/amount'
import { AmountInput, type AmountInputProps } from './AmountInput'

type DemoProps = Omit<AmountInputProps, 'value' | 'onValueChange'> & {
  initial?: string
}

// The field is controlled, so each story keeps the value in state.
function Demo({ initial = '', ...props }: DemoProps) {
  const [value, setValue] = useState(initial)
  return <AmountInput {...props} value={value} onValueChange={setValue} />
}

const meta = {
  title: 'Components/AmountInput',
  component: AmountInput,
  args: {
    value: '',
    onValueChange: () => {},
    currency: 'USD',
    currencySymbol: '$',
    maxDecimals: 2,
    'aria-label': 'Amount',
  },
  argTypes: {
    size: { control: 'inline-radio', options: ['md', 'lg'] },
  },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AmountInput>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: (args) => <Demo {...args} />,
}

export const Grouped: Story = {
  name: 'Digit grouping',
  render: (args) => <Demo {...args} initial="1234567.89" />,
}

export const WithBalance: Story = {
  name: 'Balance and Max',
  render: (args) => <Demo {...args} available="2500.75" />,
}

export const Stablecoin: Story = {
  name: 'Six decimals',
  render: (args) => (
    <Demo
      {...args}
      currency="ACUSD"
      currencySymbol={undefined}
      currencyKind="stablecoin"
      maxDecimals={6}
      initial="480.123456"
      available="1000.5"
    />
  ),
}

export const Shares: Story = {
  render: (args) => (
    <Demo
      {...args}
      aria-label="Quantity"
      currency="ACME"
      currencySymbol={undefined}
      currencyKind="equity"
      maxDecimals={6}
      initial="2.5"
    />
  ),
}

export const Medium: Story = {
  name: 'Medium size',
  render: (args) => <Demo {...args} size="md" initial="250" />,
}

function WithValidation(props: DemoProps) {
  const available = '2500.75'
  const [value, setValue] = useState('3000')
  const tooMuch = compareDecimals(value || '0', available) === 1
  return (
    <Field
      label="Amount"
      hint="Withdrawals arrive in one to three business days."
      error={tooMuch ? 'That is more than your available balance.' : undefined}
    >
      <AmountInput
        {...props}
        aria-label={undefined}
        value={value}
        onValueChange={setValue}
        available={available}
      />
    </Field>
  )
}

export const InAField: Story = {
  name: 'In a field, with an error',
  render: (args) => <WithValidation {...args} />,
}

export const Disabled: Story = {
  render: (args) => (
    <Field label="Amount" disabled>
      <Demo
        {...args}
        aria-label={undefined}
        initial="100.00"
        available="2500.75"
      />
    </Field>
  ),
}
