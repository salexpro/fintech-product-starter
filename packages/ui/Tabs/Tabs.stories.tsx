import type { Meta, StoryObj } from '@storybook/react-vite'

import { Tabs, TabsContent, TabsList, TabsTrigger } from './Tabs'

const meta = {
  title: 'Components/Tabs',
  component: Tabs,
} satisfies Meta<typeof Tabs>

export default meta
type Story = StoryObj<typeof meta>

const Panels = () => (
  <>
    <TabsContent value="all" className="text-body-sm text-fg-muted">
      Every transfer and order.
    </TabsContent>
    <TabsContent value="deposits" className="text-body-sm text-fg-muted">
      Money coming in.
    </TabsContent>
    <TabsContent value="withdrawals" className="text-body-sm text-fg-muted">
      Money going out.
    </TabsContent>
  </>
)

export const Segmented: Story = {
  render: () => (
    <Tabs defaultValue="all">
      <TabsList aria-label="Activity">
        <TabsTrigger value="all">All</TabsTrigger>
        <TabsTrigger value="deposits">Deposits</TabsTrigger>
        <TabsTrigger value="withdrawals">Withdrawals</TabsTrigger>
      </TabsList>
      <Panels />
    </Tabs>
  ),
}

export const Underline: Story = {
  render: () => (
    <Tabs defaultValue="deposits">
      <TabsList variant="underline" aria-label="Activity">
        <TabsTrigger value="all">All</TabsTrigger>
        <TabsTrigger value="deposits">Deposits</TabsTrigger>
        <TabsTrigger value="withdrawals">Withdrawals</TabsTrigger>
      </TabsList>
      <Panels />
    </Tabs>
  ),
}

export const WithDisabledTab: Story = {
  render: () => (
    <Tabs defaultValue="all">
      <TabsList aria-label="Activity">
        <TabsTrigger value="all">All</TabsTrigger>
        <TabsTrigger value="deposits">Deposits</TabsTrigger>
        <TabsTrigger value="withdrawals" disabled>
          Withdrawals
        </TabsTrigger>
      </TabsList>
      <Panels />
    </Tabs>
  ),
}
