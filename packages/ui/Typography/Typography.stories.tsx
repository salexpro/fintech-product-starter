import type { Meta, StoryObj } from '@storybook/react-vite'

import { Typography } from './Typography'

const meta = {
  title: 'Components/Typography',
  component: Typography,
  args: { children: 'Move money with confidence' },
  argTypes: {
    variant: {
      control: 'select',
      options: [
        'display',
        'h1',
        'h2',
        'h3',
        'h4',
        'body-lg',
        'body',
        'body-sm',
        'label',
        'caption',
      ],
    },
    tone: {
      control: 'select',
      options: [
        'default',
        'muted',
        'subtle',
        'brand',
        'positive',
        'negative',
        'danger',
      ],
    },
  },
} satisfies Meta<typeof Typography>

export default meta
type Story = StoryObj<typeof meta>

export const Playground: Story = {}

export const Scale: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      <Typography variant="display">Display 48</Typography>
      <Typography variant="h1">Heading 1, 36</Typography>
      <Typography variant="h2">Heading 2, 28</Typography>
      <Typography variant="h3">Heading 3, 22</Typography>
      <Typography variant="h4">Heading 4, 18</Typography>
      <Typography variant="body-lg">
        Body large, 18. For lead paragraphs.
      </Typography>
      <Typography variant="body">Body, 16. The default for text.</Typography>
      <Typography variant="body-sm">
        Body small, 14. For dense screens and controls.
      </Typography>
      <Typography variant="label">Label, 14 medium</Typography>
      <Typography variant="caption">Caption, 12</Typography>
    </div>
  ),
}

export const Tones: Story = {
  render: () => (
    <div className="flex flex-col gap-2">
      <Typography tone="default">Default text</Typography>
      <Typography tone="muted">Muted text for secondary details</Typography>
      <Typography tone="subtle">Subtle text for hints and metadata</Typography>
      <Typography tone="brand">Brand text for links and emphasis</Typography>
      <Typography tone="positive">+1,250.00 USD</Typography>
      <Typography tone="negative">{'−'}86.40 USD</Typography>
      <Typography tone="danger">This transfer failed</Typography>
    </div>
  ),
}

/** numeric lines digits up; mono suits references and addresses. */
export const Figures: Story = {
  render: () => (
    <div className="flex w-64 flex-col gap-1">
      {['1,111.11', '88,000.00', '7.10'].map((amount) => (
        <Typography key={amount} numeric className="text-right">
          {amount}
        </Typography>
      ))}
      <Typography mono variant="body-sm" tone="muted">
        TRF-7Q2K-91XD
      </Typography>
    </div>
  ),
}

/** as changes the element without changing the look. */
export const SemanticOverride: Story = {
  render: () => (
    <Typography as="h2" variant="h4">
      An h2 styled as heading 4
    </Typography>
  ),
}
