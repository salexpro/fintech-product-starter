import { useEffect } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import { inOwnFrame } from '../.storybook/own-frame'
import { Button } from '../Button'
import { Toaster, toast } from './Toast'

const meta = {
  title: 'Components/Toast',
  component: Toaster,
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="min-h-80">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Toaster>

export default meta
type Story = StoryObj<typeof meta>

/** Press a button to show each kind. */
export const Kinds: Story = {
  render: (args) => (
    <>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() =>
            toast.success('Bank account linked', {
              description: 'You can now add money from it.',
            })
          }
        >
          Success
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            toast.info('Withdrawal requested', {
              description: 'We will email you when it settles.',
            })
          }
        >
          Info
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            toast.warning('Your session ends in 2 minutes', {
              action: { label: 'Stay signed in', onClick: () => undefined },
            })
          }
        >
          Warning
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            toast.error('Could not save your settings', {
              description: 'Check your connection and try again.',
            })
          }
        >
          Error
        </Button>
      </div>
      <Toaster {...args} />
    </>
  ),
}

function ShowOnMount() {
  useEffect(() => {
    toast.success('Bank account linked', {
      id: 'visible-story',
      description: 'You can now add money from it.',
      duration: Infinity,
    })
  }, [])
  return null
}

/** Shown on load, so snapshots and docs have a toast on screen. */
export const Visible: Story = {
  parameters: { docs: inOwnFrame('22rem') },
  render: (args) => (
    <>
      <ShowOnMount />
      <Toaster {...args} position="top-left" />
    </>
  ),
}
