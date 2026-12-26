import type { Meta, StoryObj } from '@storybook/react-vite'

import { Card } from '../Card'
import { StatusPill, type StatusPillStatus } from '../StatusPill'
import { DataTable, type DataTableColumn } from './DataTable'

interface Movement {
  id: string
  amount: string
  asset: 'USD' | 'ACUSD'
  kind: 'Deposit' | 'Withdrawal'
  customer: string
  status: StatusPillStatus
  why: string | null
  since: string
}

const movements: Movement[] = [
  {
    id: '6c1f0d2e-0000-4000-8000-000000000001',
    amount: '12500.00',
    asset: 'USD',
    kind: 'Withdrawal',
    customer: 'Jordan Lee',
    status: 'held',
    why: 'It is over the limit from which a person looks',
    since: 'Mar 2, 9:00 AM',
  },
  {
    id: '6c1f0d2e-0000-4000-8000-000000000002',
    amount: '250.665',
    asset: 'ACUSD',
    kind: 'Withdrawal',
    customer: 'Sam Patel',
    status: 'processing',
    why: null,
    since: 'Mar 2, 9:14 AM',
  },
  {
    id: '6c1f0d2e-0000-4000-8000-000000000003',
    amount: '1000000.00',
    asset: 'USD',
    kind: 'Deposit',
    customer: 'A customer with a rather long name',
    status: 'settled',
    why: null,
    since: 'Mar 2, 10:02 AM',
  },
]

const columns: DataTableColumn<Movement>[] = [
  {
    id: 'amount',
    header: 'Amount',
    width: '11rem',
    unit: 'ACUSD',
    amount: ({ amount, asset }) => ({
      value: amount,
      ...(asset === 'USD' ? { symbol: '$' } : { currency: asset }),
    }),
  },
  {
    id: 'kind',
    header: 'Kind',
    width: '7rem',
    cell: (row) => row.kind,
    onSmall: 'line',
  },
  {
    id: 'customer',
    header: 'Customer',
    cell: (row) => row.customer,
    onSmall: 'line',
  },
  {
    id: 'status',
    header: 'State',
    width: '7rem',
    cell: (row) => <StatusPill status={row.status} />,
    onSmall: 'aside',
  },
  { id: 'why', header: 'Why', cell: (row) => row.why, grow: true },
  {
    id: 'since',
    header: 'Waiting since',
    width: '9rem',
    cell: (row) => row.since,
    numeric: true,
    hideOnSmall: true,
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

/**
 * Each row leads to its record. Click anywhere on a row, or tab to its link.
 * The amounts have their decimal marks under each other, and a reason that is
 * too long for the room left is cut.
 */
export const Default: Story = {
  parameters: {
    percy: {
      additionalSnapshots: [{ suffix: ' (dark)', globals: { theme: 'dark' } }],
    },
  },
}

/**
 * At 320 px each row is a card: the amount with its state across from it, a
 * line under it, and what needs a label. Nothing scrolls sideways.
 */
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
