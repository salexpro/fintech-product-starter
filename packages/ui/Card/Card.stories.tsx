import type { Meta, StoryObj } from '@storybook/react-vite'

import { Button } from '../Button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from './Card'

const meta = {
  title: 'Components/Card',
  component: Card,
  decorators: [
    (Story) => (
      <div className="max-w-md">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Card>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [
        { suffix: ' (light)', globals: { theme: 'light' } },
      ],
    },
  },
  render: (args) => (
    <Card {...args}>
      <CardHeader>
        <CardTitle>Cash balance</CardTitle>
        <CardDescription>Available to withdraw or invest.</CardDescription>
      </CardHeader>
      <CardContent>
        <p className="text-h2 tabular-nums">12,480.20 USD</p>
      </CardContent>
      <CardFooter>
        <Button>Add money</Button>
        <Button variant="outline">Withdraw</Button>
      </CardFooter>
    </Card>
  ),
}

export const Variants: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      {(['default', 'muted', 'outline'] as const).map((variant) => (
        <Card key={variant} variant={variant}>
          <CardHeader>
            <CardTitle className="capitalize">{variant}</CardTitle>
            <CardDescription>
              Groups related content on a surface.
            </CardDescription>
          </CardHeader>
        </Card>
      ))}
    </div>
  ),
}

export const SmallPadding: Story = {
  render: () => (
    <Card padding="sm">
      <CardTitle>Compact card</CardTitle>
      <CardDescription>For dense lists and side panels.</CardDescription>
    </Card>
  ),
}
