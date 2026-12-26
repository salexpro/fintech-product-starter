import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import { Field } from '../Field'
import { compareDecimals } from '../lib/amount'
import {
  AmountInput,
  type AmountInputProps,
  type PasteRefusal,
} from './AmountInput'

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

/**
 * A typed mark that was taken for grouping, or could have been: the
 * field says under itself what it read, in full. With six decimals
 * "1,500" is fifteen hundred in en-US, and "1.500" one and a half.
 */
export const ReadsBack: Story = {
  name: 'A typed mark, read back',
  render: (args) => (
    <Field label="Amount" hint="Type 1,500 or 1.500 to see how it is read.">
      <Demo
        {...args}
        aria-label={undefined}
        currency="ACUSD"
        currencySymbol={undefined}
        currencyKind="stablecoin"
        maxDecimals={6}
      />
    </Field>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByRole('textbox'), '1,500')
  },
}

// The value stays "1234567.89". Only what the field shows follows the
// locale, and so does what a typed "1,500" is with more than two decimals.
export const CommaDecimal: Story = {
  name: 'Comma decimal (pt-PT)',
  render: (args) => (
    <Demo
      {...args}
      locale="pt-PT"
      currency="EUR"
      currencySymbol="€"
      initial="1234567.89"
      available="2500.75"
    />
  ),
}

/** The message a form could give for each refused paste. */
function pasteMessage(reason: PasteRefusal, text: string) {
  if (reason === 'ambiguous') {
    const digits = text.replace(/\D/g, '')
    const decimal = `${digits.slice(0, -3)}.${digits.slice(-3)}`
    return `"${text}" could mean ${digits} or ${decimal}. Type the amount instead.`
  }
  if (reason === 'partial') {
    return 'Select the whole amount to paste over it, or paste digits only.'
  }
  return `"${text}" is not an amount.`
}

function WithRefusedPaste(props: DemoProps) {
  const [value, setValue] = useState('')
  // Starts as if "1,234" had just been pasted, so the message shows
  const [message, setMessage] = useState<string | undefined>(
    pasteMessage('ambiguous', '1,234')
  )
  return (
    <Field
      label="Amount"
      hint="Paste 1,234 or 1.234 to see the field refuse it."
      error={message}
    >
      <AmountInput
        {...props}
        aria-label={undefined}
        value={value}
        onValueChange={(next) => {
          setValue(next)
          setMessage(undefined)
        }}
        onPasteRefused={(reason, text) =>
          setMessage(pasteMessage(reason, text))
        }
      />
    </Field>
  )
}

export const RefusedPaste: Story = {
  name: 'A refused paste',
  render: (args) => <WithRefusedPaste {...args} />,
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
