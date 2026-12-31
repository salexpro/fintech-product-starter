import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Tabs, TabsContent, TabsList, TabsTrigger } from '../Tabs'
import { ContentState, type ContentStateStatus } from './ContentState'

const renderState = (
  status: ContentStateStatus,
  props: Partial<Parameters<typeof ContentState>[0]> = {}
) =>
  render(
    <ContentState
      status={status}
      minHeight="15rem"
      empty={{ title: 'No transfers yet' }}
      {...props}
    >
      <p>Transfer list</p>
    </ContentState>
  )

describe('ContentState', () => {
  it.each<ContentStateStatus>(['loading', 'empty', 'error', 'ready'])(
    'keeps the same minimum height when %s',
    (status) => {
      const { container } = renderState(status)
      const box = container.firstElementChild as HTMLElement
      expect(box.style.minHeight).toBe('15rem')
      expect(box).toHaveAttribute('data-status', status)
    }
  )

  it('announces loading and hides the content', () => {
    const { container } = renderState('loading')
    expect(container.firstElementChild).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Loading')).toBeInTheDocument()
    expect(screen.queryByText('Transfer list')).not.toBeInTheDocument()
  })

  it('shows a custom placeholder while loading', () => {
    renderState('loading', { loading: <div>Skeleton rows</div> })
    expect(screen.getByText('Skeleton rows')).toBeInTheDocument()
  })

  it('explains an empty state', () => {
    renderState('empty')
    expect(screen.getByText('No transfers yet')).toBeInTheDocument()
    expect(screen.queryByText('Transfer list')).not.toBeInTheDocument()
  })

  it('reports an error as an alert with a retry', async () => {
    const onRetry = vi.fn()
    renderState('error', { error: { onRetry } })
    expect(screen.getByRole('alert')).toHaveTextContent('This did not load')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('shows the content when ready', () => {
    const { container } = renderState('ready')
    expect(screen.getByText('Transfer list')).toBeInTheDocument()
    expect(container.firstElementChild).not.toHaveAttribute('aria-busy')
  })

  it('keeps its height while the next content loads, and lets go of it after', () => {
    const height = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(264)
    const { container, rerender } = render(
      <ContentState status="ready">Six rows</ContentState>
    )
    const box = container.firstElementChild as HTMLElement
    expect(box.style.height).toBe('')
    rerender(<ContentState status="loading" loading={<p>Placeholder</p>} />)
    expect(box.style.height).toBe('264px')
    rerender(<ContentState status="ready">Two rows</ContentState>)
    expect(box.style.height).toBe('')
    height.mockRestore()
  })

  it('knows the height of the tab before, although it is a new panel', async () => {
    const height = vi
      .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
      .mockReturnValue(85)
    render(
      <Tabs defaultValue="parked">
        <TabsList aria-label="View">
          <TabsTrigger value="parked">Parked</TabsTrigger>
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
        <TabsContent value="parked">
          <ContentState status="ready">One row</ContentState>
        </TabsContent>
        <TabsContent value="all">
          <ContentState status="loading" />
        </TabsContent>
      </Tabs>
    )
    await userEvent.click(screen.getByRole('tab', { name: 'All' }))
    const box = screen.getByRole('tabpanel').firstElementChild as HTMLElement
    // Less than the smallest height, which is for a first look
    expect(box).toHaveStyle({ height: '85px', minHeight: '0px' })
    height.mockRestore()
  })

  it('has nothing to keep the first time', () => {
    const { container } = render(<ContentState status="loading" />)
    expect((container.firstElementChild as HTMLElement).style.height).toBe('')
  })
})
