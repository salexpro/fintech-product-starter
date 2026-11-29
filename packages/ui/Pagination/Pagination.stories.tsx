import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import { Pagination } from './Pagination'

const meta = {
  title: 'Components/Pagination',
  component: Pagination,
  parameters: { layout: 'centered' },
  args: { page: 1, pageCount: 10, onPageChange: () => undefined },
} satisfies Meta<typeof Pagination>

export default meta
type Story = StoryObj<typeof meta>

export const Interactive: Story = {
  render: (args) => {
    const [page, setPage] = useState(args.page)
    return <Pagination {...args} page={page} onPageChange={setPage} />
  },
}

export const FirstPage: Story = {}

export const MiddlePage: Story = { args: { page: 6 } }

export const LastPage: Story = { args: { page: 10 } }

export const FewPages: Story = { args: { page: 2, pageCount: 4 } }
