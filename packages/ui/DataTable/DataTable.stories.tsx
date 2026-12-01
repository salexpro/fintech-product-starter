import type { Meta, StoryObj } from '@storybook/react-vite'

import { AmountDisplay } from '../AmountDisplay'
import { Card } from '../Card'
import { StatusPill, type StatusPillStatus } from '../StatusPill'
import { DataTable, type DataTableColumn } from './DataTable'

interface Movement {
  id: string
  amount: string
  kind: 'Deposit' | 'Withdrawal'
  customer: string
  status: StatusPillStatus
  since: string
}

const movements: Movement[] = [
  {
    id: '6c1f0d2e-0000-4000-8000-000000000001',
    amount: '12500.00',
    kind: 'Withdrawal',
    customer: 'Jordan Lee',
    status: 'held',
    since: 'Mar 2, 9:00 AM',
  },
  {
    id: '6c1f0d2e-0000-4000-8000-000000000002',
    amount: '250.66',
    kind: 'Withdrawal',
    customer: 'Sam Patel',
    status: 'processing',
    since: 'Mar 2, 9:14 AM',
  },
  {
    id: '6c1f0d2e-0000-4000-8000-000000000003',
    amount: '1000000.00',
    kind: 'Deposit',
    customer: 'A customer with a rather long name',
    status: 'settled',
    since: 'Mar 2, 10:02 AM',
  },
]

const columns: DataTableColumn<Movement>[] = [
  {
    id: 'amount',
    header: 'Amount',
    cell: (row) => <AmountDisplay value={row.amount} symbol="$" />,
  },
  { id: 'kind', header: 'Kind', cell: (row) => row.kind },
  { id: 'customer', header: 'Customer', cell: (row) => row.customer },
  {
    id: 'since',
    header: 'Waiting since',
    cell: (row) => row.since,
    numeric: true,
    hideOnSmall: true,
  },
  {
    id: 'status',
    header: 'State',
    cell: (row) => <StatusPill status={row.status} />,
  },
]

const meta = {
  title: 'Components/DataTable',
  component: DataTable<Movement>,
  args: {
    columns,
    rows: movements,
    rowKey: (row) => row.id,
    caption: 'Movements that wait for a person, the oldest first',
    rowHref: (row) => `#${row.id}`,
    empty: {
      title: 'Nothing is waiting',
      description: 'A movement that a check flags shows up here.',
    },
  },
  decorators: [
    (Story) => (
      <Card padding="none" className="overflow-hidden">
        <Story />
      </Card>
    ),
  ],
} satisfies Meta<typeof DataTable<Movement>>

export default meta
type Story = StoryObj<typeof meta>

/** Each row leads to its record. Click anywhere on a row, or tab to its link. */
export const Default: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
}

/** At 320 px each row is a card of labels and values. Nothing scrolls sideways. */
export const OnAPhone: Story = {
  globals: { viewport: { value: 'smallMobile', isRotated: false } },
}

export const VisibleCaption: Story = {
  args: { showCaption: true },
}

/** Rows that lead nowhere: no link and no pointer. */
export const WithoutLinks: Story = {
  args: { rowHref: undefined },
}

export const Loading: Story = {
  args: { rows: undefined, loading: true },
}

export const Empty: Story = {
  args: { rows: [] },
}

export const Error: Story = {
  args: {
    rows: undefined,
    error: {
      title: 'The movements did not load',
      description: 'Nothing was changed. Try again in a moment.',
      onRetry: () => undefined,
    },
  },
}
