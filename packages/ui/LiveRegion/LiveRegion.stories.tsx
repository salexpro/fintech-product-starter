import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import { Button } from '../Button'
import { LiveRegion, useAnnounce } from './LiveRegion'

const meta = {
  title: 'Components/LiveRegion',
  component: LiveRegion,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof LiveRegion>

export default meta
type Story = StoryObj<typeof meta>

/**
 * The region itself is hidden from sight. This screen echoes what it
 * last said, so the story shows what a screen reader hears.
 */
function OrderScreen() {
  const announce = useAnnounce()
  const [said, setSaid] = useState('Nothing yet.')
  const say = (message: string) => {
    announce(message)
    setSaid(message)
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => say('Order filled.')}>
          A poll brings a fill
        </Button>
        <Button
          variant="outline"
          onClick={() => say('Order cancelled. What was not filled is free.')}
        >
          Cancel order
        </Button>
      </div>
      <p className="text-body-sm text-fg-muted">
        A screen reader hears: <span className="text-fg">{said}</span>
      </p>
    </div>
  )
}

export const Announcements: Story = {
  render: () => (
    <LiveRegion>
      <OrderScreen />
    </LiveRegion>
  ),
}
