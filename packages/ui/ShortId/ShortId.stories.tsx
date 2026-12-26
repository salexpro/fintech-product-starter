import type { Meta, StoryObj } from '@storybook/react-vite'

import { InfoList, InfoRow } from '../InfoRow'
import { ShortId } from './ShortId'

const meta = {
  title: 'Components/ShortId',
  component: ShortId,
  args: {
    value: '0x24e626906b23153c9254734de258d5782ea5d5ca7e8d50c150f9b3027d0d0f7d',
    label: 'reference',
  },
} satisfies Meta<typeof ShortId>

export default meta
type Story = StoryObj<typeof meta>

/** The hash of a transaction. The title and the button have all of it. */
export const Default: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
}

/** What comes before the last colon is the kind of id, and is left out. */
export const WithAKind: Story = {
  args: {
    value: 'payout:adf412e3-c1e0-598b-89d4-9f94a7ae2c68',
    label: 'key',
  },
}

/** One that is short already stays as it is. */
export const Short: Story = {
  args: { value: 'po_1042', label: 'reference' },
}

/** In a line of facts. */
export const InARow: Story = {
  render: (args) => (
    <InfoList className="max-w-sm">
      <InfoRow label="Reference" value={<ShortId {...args} />} />
      <InfoRow label="Status checks" value="2" />
    </InfoList>
  ),
}
