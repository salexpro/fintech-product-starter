import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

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
})
