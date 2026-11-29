import type { Meta, StoryObj } from '@storybook/react-vite'
import { Building2, Zap } from 'lucide-react'

import { RadioCard, RadioCardGroup } from './RadioCard'

const meta = {
  title: 'Components/RadioCard',
  component: RadioCardGroup,
  decorators: [
    (Story) => (
      <div className="max-w-md">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RadioCardGroup>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  render: () => (
    <RadioCardGroup defaultValue="standard" aria-label="Transfer speed">
      <RadioCard
        value="standard"
        icon={<Building2 />}
        title="Standard transfer"
        description="Arrives in 1 to 3 business days."
        aside="Free"
      />
      <RadioCard
        value="instant"
        icon={<Zap />}
        title="Instant transfer"
        description="Arrives in minutes, day or night."
        aside="1.5%"
      />
    </RadioCardGroup>
  ),
}

export const NothingSelected: Story = {
  render: () => (
    <RadioCardGroup aria-label="Account type">
      <RadioCard
        value="personal"
        title="Personal"
        description="For your own money."
      />
      <RadioCard
        value="business"
        title="Business"
        description="For a company you own or run."
      />
    </RadioCardGroup>
  ),
}

export const WithDisabledOption: Story = {
  render: () => (
    <RadioCardGroup defaultValue="standard" aria-label="Transfer speed">
      <RadioCard
        value="standard"
        title="Standard transfer"
        description="Arrives in 1 to 3 business days."
      />
      <RadioCard
        value="instant"
        title="Instant transfer"
        description="Not available for this bank yet."
        disabled
      />
    </RadioCardGroup>
  ),
}
