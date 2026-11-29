import type { Meta, StoryObj } from '@storybook/react-vite'

import { inOwnFrame } from '../.storybook/own-frame'
import { Field } from '../Field'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from './Select'

const meta = {
  title: 'Components/Select',
  component: Select,
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Select>

export default meta
type Story = StoryObj<typeof meta>

const Options = () => (
  <SelectContent>
    <SelectGroup>
      <SelectLabel>Cash</SelectLabel>
      <SelectItem value="usd">US dollar (USD)</SelectItem>
      <SelectItem value="acusd">Acme dollar (ACUSD)</SelectItem>
    </SelectGroup>
    <SelectSeparator />
    <SelectGroup>
      <SelectLabel>Unavailable</SelectLabel>
      <SelectItem value="eur" disabled>
        Euro (EUR)
      </SelectItem>
    </SelectGroup>
  </SelectContent>
)

export const Default: Story = {
  render: () => (
    <Field label="Currency">
      <Select>
        <SelectTrigger>
          <SelectValue placeholder="Choose a currency" />
        </SelectTrigger>
        <Options />
      </Select>
    </Field>
  ),
}

export const WithValue: Story = {
  render: () => (
    <Field label="Currency" hint="Balances settle in this currency.">
      <Select defaultValue="usd">
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <Options />
      </Select>
    </Field>
  ),
}

/** Open, as it looks on screen. */
export const Open: Story = {
  parameters: {
    layout: 'padded',
    docs: inOwnFrame('18rem'),
    // While the list is open, Radix hides the rest of the page from screen
    // readers, trigger included. That is intended, so the rule is off here.
    a11y: {
      config: { rules: [{ id: 'aria-hidden-focus', enabled: false }] },
    },
  },
  render: () => (
    <div className="h-64">
      <Field label="Currency">
        <Select defaultValue="usd" defaultOpen>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <Options />
        </Select>
      </Field>
    </div>
  ),
}

export const Invalid: Story = {
  render: () => (
    <Field label="Currency" error="Choose a currency">
      <Select>
        <SelectTrigger>
          <SelectValue placeholder="Choose a currency" />
        </SelectTrigger>
        <Options />
      </Select>
    </Field>
  ),
}

export const Disabled: Story = {
  render: () => (
    <Field label="Currency" disabled>
      <Select defaultValue="usd">
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <Options />
      </Select>
    </Field>
  ),
}
