import type { Meta, StoryObj } from '@storybook/react-vite'

import { StepUpButton } from './StepUpButton'

const meta = {
  title: 'Components/StepUpButton',
  component: StepUpButton,
  parameters: { layout: 'centered' },
  args: { children: 'Sign out other sessions', variant: 'outline' },
  argTypes: {
    variant: {
      control: 'select',
      options: ['primary', 'secondary', 'outline', 'ghost', 'danger'],
    },
    size: { control: 'inline-radio', options: ['sm', 'md', 'lg'] },
  },
} satisfies Meta<typeof StepUpButton>

export default meta
type Story = StoryObj<typeof meta>

/** Pressing it will ask for a code. Hover or focus it for the hint. */
export const Required: Story = {}

/** A verification is still fresh, so no code will be asked for. */
export const Verified: Story = {
  args: { verified: true },
}

/** The prompt is open. */
export const Verifying: Story = {
  args: { verifying: true },
}

export const States: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
  render: (args) => (
    <div className="flex flex-wrap items-center gap-3">
      <StepUpButton {...args}>Needs a code</StepUpButton>
      <StepUpButton {...args} verified>
        Verified
      </StepUpButton>
      <StepUpButton {...args} verifying>
        Verifying
      </StepUpButton>
      <StepUpButton {...args} disabled>
        Disabled
      </StepUpButton>
      <StepUpButton {...args} variant="primary">
        Change role
      </StepUpButton>
      <StepUpButton {...args} variant="danger">
        Remove access
      </StepUpButton>
    </div>
  ),
}

export const Sizes: Story = {
  render: (args) => (
    <div className="flex flex-wrap items-center gap-3">
      <StepUpButton {...args} size="sm">
        Small
      </StepUpButton>
      <StepUpButton {...args} size="md">
        Medium
      </StepUpButton>
      <StepUpButton {...args} size="lg">
        Large
      </StepUpButton>
    </div>
  ),
}
