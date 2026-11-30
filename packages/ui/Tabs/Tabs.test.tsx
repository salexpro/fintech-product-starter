import { createRef } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Tabs, TabsContent, TabsList, TabsTrigger } from './Tabs'

/** Where each tab sits, by label. The test DOM does no layout of its own. */
const layout: Record<string, { left: number; width: number }> = {
  All: { left: 4, width: 40 },
  Deposits: { left: 48, width: 84 },
  Withdrawals: { left: 136, width: 108 },
}

function stubLayout() {
  const box = (element: HTMLElement) => layout[element.textContent ?? '']
  const stub = (
    name: 'offsetLeft' | 'offsetTop' | 'offsetWidth' | 'offsetHeight',
    read: (element: HTMLElement) => number
  ) =>
    vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return read(this)
    })

  stub('offsetLeft', (element) => box(element)?.left ?? 0)
  stub('offsetTop', (element) => (box(element) ? 4 : 0))
  stub('offsetWidth', (element) => box(element)?.width ?? 0)
  stub('offsetHeight', (element) => (box(element) ? 32 : 0))
}

function ActivityTabs(props: { variant?: 'segmented' | 'underline' }) {
  return (
    <Tabs defaultValue="all">
      <TabsList aria-label="Activity" {...props}>
        <TabsTrigger value="all">All</TabsTrigger>
        <TabsTrigger value="deposits">Deposits</TabsTrigger>
        <TabsTrigger value="withdrawals">Withdrawals</TabsTrigger>
      </TabsList>
      <TabsContent value="all">Every transfer and order.</TabsContent>
      <TabsContent value="deposits">Money coming in.</TabsContent>
      <TabsContent value="withdrawals">Money going out.</TabsContent>
    </Tabs>
  )
}

const indicator = () =>
  screen
    .getByRole('tablist')
    .querySelector<HTMLElement>('[data-slot="tabs-indicator"]')

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Tabs', () => {
  it('places the indicator on the active tab', () => {
    stubLayout()
    render(<ActivityTabs />)

    expect(screen.getByRole('tablist')).toHaveAttribute(
      'data-indicator',
      'sliding'
    )
    expect(indicator()).toHaveStyle({
      width: '40px',
      height: '32px',
      translate: '4px 4px',
    })
  })

  it('moves the indicator when another tab is chosen', async () => {
    stubLayout()
    const user = userEvent.setup()
    render(<ActivityTabs />)

    await user.click(screen.getByRole('tab', { name: 'Withdrawals' }))

    expect(screen.getByRole('tabpanel')).toHaveTextContent('Money going out.')
    await waitFor(() =>
      expect(indicator()).toHaveStyle({
        width: '108px',
        translate: '136px 4px',
      })
    )
  })

  it('follows the keyboard', async () => {
    stubLayout()
    const user = userEvent.setup()
    render(<ActivityTabs variant="underline" />)

    await user.tab()
    await user.keyboard('{ArrowRight}')

    expect(screen.getByRole('tab', { name: 'Deposits' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await waitFor(() =>
      expect(indicator()).toHaveStyle({ width: '84px', translate: '48px 4px' })
    )
  })

  it('keeps the indicator out of the accessibility tree', () => {
    stubLayout()
    render(<ActivityTabs />)

    expect(indicator()).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getAllByRole('tab')).toHaveLength(3)
  })

  it('lets each tab draw its own active state until tabs are measured', () => {
    // No layout: the same state as server-rendered markup before hydration
    render(<ActivityTabs />)

    expect(screen.getByRole('tablist')).toHaveAttribute(
      'data-indicator',
      'static'
    )
    expect(indicator()).toBeNull()
    expect(screen.getByRole('tab', { name: 'All' })).toHaveAttribute(
      'data-state',
      'active'
    )
  })

  it('passes the list ref on to the caller', () => {
    const ref = createRef<HTMLDivElement>()
    render(
      <Tabs defaultValue="all">
        <TabsList ref={ref} aria-label="Activity">
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>
    )

    expect(ref.current).toBe(screen.getByRole('tablist'))
  })

  it('takes no asChild, since the list renders the tabs and the indicator', () => {
    // Radix's asChild takes exactly one child, so the prop is left out
    // of TabsListProps. Type checking fails if it comes back.
    // @ts-expect-error asChild is not a TabsList prop
    expect(<TabsList asChild />).toBeTruthy()
  })
})
