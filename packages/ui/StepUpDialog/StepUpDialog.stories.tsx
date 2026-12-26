import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import { inOwnFrame } from '../.storybook/own-frame'
import { Button } from '../Button'
import { InfoList, InfoRow } from '../InfoRow'
import { StepUpButton } from '../StepUpButton'
import { StepUpDialog, type StepUpDialogProps } from './StepUpDialog'

const meta = {
  title: 'Components/StepUpDialog',
  component: StepUpDialog,
  parameters: { layout: 'fullscreen', docs: inOwnFrame('30rem') },
  args: {
    open: true,
    onOpenChange: () => undefined,
    onVerify: async () => undefined,
    description:
      'Enter the 6-digit code from your authenticator app to sign out your other sessions.',
  },
  decorators: [
    (Story) => (
      <div className="min-h-[30rem]">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof StepUpDialog>

export default meta
type Story = StoryObj<typeof meta>

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function Demo(props: Partial<StepUpDialogProps>) {
  const [open, setOpen] = useState(false)
  const [verified, setVerified] = useState(false)
  return (
    <div className="p-6">
      <StepUpButton
        variant="outline"
        verified={verified}
        verifying={open}
        onClick={() => setOpen(true)}
      >
        Sign out other sessions
      </StepUpButton>
      <StepUpDialog
        description="Enter the 6-digit code from your authenticator app to sign out your other sessions."
        onVerify={async () => {
          await wait(900)
          setVerified(true)
        }}
        {...props}
        open={open}
        onOpenChange={setOpen}
      />
    </div>
  )
}

/**
 * Closed until the button is pressed. Any six digits pass. Cancel,
 * Escape and a verified code all give focus back to the button.
 */
export const Default: Story = {
  parameters: { docs: { story: { inline: true } } },
  render: () => <Demo />,
}

/** Open on load, as it looks on screen. */
export const Open: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
}

/**
 * A code that approves one payment. The person sees how much and to whom
 * before they give it.
 */
export const Payment: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
  args: {
    title: 'Send 5.00 ACUSD',
    details: (
      <InfoList>
        <InfoRow label="To" value="My wallet, 0x600d...0001" />
      </InfoList>
    ),
    description:
      'Enter the 6-digit code from your authenticator app to approve this and nothing else.',
  },
}

/** For someone with a passkey: it comes first, and the code under it. */
export const WithPasskey: Story = {
  args: {
    description:
      'Use a passkey, or enter the 6-digit code from your authenticator app to sign out your other sessions.',
    onUsePasskey: async () => undefined,
  },
}

/** The person has no authenticator app yet. */
export const Unavailable: Story = {
  args: { state: 'unavailable' },
}

/** Waiting to learn how the person can verify. */
export const Loading: Story = {
  args: { state: 'loading' },
}

/** Every code is refused: the dialog stays open and says so. */
export const WrongCode: Story = {
  parameters: { docs: { story: { inline: true } } },
  render: () => (
    <Demo
      onVerify={async () => {
        await wait(600)
        throw new Error('Refused')
      }}
    />
  ),
}

/** On a 320 px phone: all six boxes fit, and nothing scrolls sideways. */
export const SmallPhone: Story = {
  args: { state: 'ready' },
  globals: { viewport: { value: 'smallMobile', isRotated: false } },
}

/**
 * With help under the field, as the public demo shows its stand-in for
 * an authenticator app. "Use this code" puts the code in the field and
 * moves the focus to Verify.
 */
export const WithCodeHelp: Story = {
  args: {
    codeHelp: ({ fill }) => (
      <div className="flex flex-wrap items-center gap-3 rounded-control bg-surface-muted p-3">
        <span className="font-mono text-h4 tabular-nums">482 913</span>
        <Button size="sm" variant="secondary" onClick={() => fill('482913')}>
          Use this code
        </Button>
      </div>
    ),
  },
}
