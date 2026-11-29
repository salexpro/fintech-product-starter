import type { Meta, StoryObj } from '@storybook/react-vite'

import { ProgressBar } from './ProgressBar'

const meta = {
  title: 'Components/ProgressBar',
  component: ProgressBar,
  args: { value: 60, 'aria-label': 'Verification progress' },
  argTypes: {
    tone: {
      control: 'inline-radio',
      options: ['brand', 'success', 'warning', 'danger'],
    },
    size: { control: 'inline-radio', options: ['sm', 'md'] },
    value: { control: { type: 'range', min: 0, max: 100 } },
  },
  decorators: [
    (Story) => (
      <div className="max-w-sm">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ProgressBar>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Tones: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      <ProgressBar value={25} aria-label="Brand" tone="brand" />
      <ProgressBar value={100} aria-label="Success" tone="success" />
      <ProgressBar value={80} aria-label="Warning" tone="warning" />
      <ProgressBar value={95} aria-label="Danger" tone="danger" />
    </div>
  ),
}

/** Daily withdrawal limit: 1,800 of 2,500 used. */
export const AgainstALimit: Story = {
  render: () => (
    <div className="flex flex-col gap-2">
      <div className="flex justify-between text-body-sm">
        <span className="text-fg-muted">Daily limit used</span>
        <span className="tabular-nums">1,800 / 2,500 USD</span>
      </div>
      <ProgressBar value={1800} max={2500} aria-label="Daily limit used" />
    </div>
  ),
}

export const Indeterminate: Story = {
  args: { value: undefined, 'aria-label': 'Checking documents' },
}

export const Small: Story = { args: { size: 'sm' } }
