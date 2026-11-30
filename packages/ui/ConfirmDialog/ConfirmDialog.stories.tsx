import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import { inOwnFrame } from '../.storybook/own-frame'
import { Button } from '../Button'
import { InfoList, InfoRow } from '../InfoRow'
import { ConfirmDialog, type ConfirmDialogProps } from './ConfirmDialog'

const meta = {
  title: 'Components/ConfirmDialog',
  component: ConfirmDialog,
  parameters: { layout: 'fullscreen', docs: inOwnFrame('30rem') },
  args: {
    open: true,
    onOpenChange: () => undefined,
    title: 'Send 250.00 USD?',
    description: 'The money leaves your account today.',
    confirmLabel: 'Send money',
    onConfirm: () => undefined,
  },
  decorators: [
    (Story) => (
      <div className="min-h-[30rem]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ConfirmDialog>

export default meta
type Story = StoryObj<typeof meta>

const Summary = () => (
  <InfoList>
    <InfoRow label="To" value="Everyday checking ...6789" />
    <InfoRow label="Fee" value="0.00 USD" numeric />
    <InfoRow label="Total" value="250.00 USD" numeric emphasis />
  </InfoList>
)

export const WithSummary: Story = {
  args: { children: <Summary /> },
}

export const Danger: Story = {
  args: {
    title: 'Remove this bank account?',
    description: 'You will need to link it again to move money.',
    confirmLabel: 'Remove',
    tone: 'danger',
  },
}

function Demo(props: Partial<ConfirmDialogProps>) {
  const [open, setOpen] = useState(false)
  return (
    <div className="p-6">
      <Button onClick={() => setOpen(true)}>Send money</Button>
      <ConfirmDialog
        title="Send 250.00 USD?"
        confirmLabel="Send money"
        onConfirm={() => undefined}
        {...props}
        open={open}
        onOpenChange={setOpen}
      >
        <Summary />
      </ConfirmDialog>
    </div>
  )
}

/**
 * Opened from state by a button, as the app opens it. Cancel, Escape
 * and Send money all give focus back to the button.
 */
export const OpenedFromAButton: Story = {
  parameters: { docs: { story: { inline: true } } },
  render: () => <Demo />,
}

/** Confirm waits 1.5 seconds, then closes. */
export const SlowConfirm: Story = {
  render: () => (
    <Demo
      onConfirm={() => new Promise((resolve) => setTimeout(resolve, 1500))}
    />
  ),
}

/** Confirm fails: the dialog stays open and says so. */
export const FailedConfirm: Story = {
  render: () => (
    <Demo
      onConfirm={() =>
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Declined')), 800)
        )
      }
    />
  ),
}
