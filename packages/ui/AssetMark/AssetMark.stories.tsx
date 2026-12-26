import type { Meta, StoryObj } from '@storybook/react-vite'

import { AssetMark } from './AssetMark'

const meta = {
  title: 'Components/AssetMark',
  component: AssetMark,
  args: { code: 'USD', symbol: '$' },
  argTypes: {
    kind: {
      control: 'inline-radio',
      options: ['fiat', 'stablecoin', 'equity'],
    },
    size: { control: 'inline-radio', options: ['sm', 'md', 'lg'] },
  },
} satisfies Meta<typeof AssetMark>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

const assets = [
  { code: 'USD', symbol: '$', kind: 'fiat', name: 'US dollar' },
  { code: 'ACUSD', kind: 'stablecoin', name: 'Acme USD' },
  { code: 'ACME', kind: 'equity', name: 'Acme Robotics' },
] as const

/** The mark is hidden from a screen reader: the name stands beside it. */
export const Kinds: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
  render: () => (
    <ul className="flex flex-col gap-3">
      {assets.map(({ name, ...asset }) => (
        <li key={asset.code} className="flex items-center gap-3">
          <AssetMark {...asset} />
          <span className="text-label text-fg">{name}</span>
        </li>
      ))}
    </ul>
  ),
}

export const Sizes: Story = {
  render: (args) => (
    <div className="flex items-center gap-3">
      <AssetMark {...args} size="sm" />
      <AssetMark {...args} size="md" />
      <AssetMark {...args} size="lg" />
    </div>
  ),
}
