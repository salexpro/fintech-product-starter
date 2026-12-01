import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { z } from 'zod'

import { defineUrlState, useUrlState } from '~lib/url-state'
import { fakeBrowser } from '~test/support/fake-navigation'

import { FilterBar } from './FilterBar'

vi.mock('next/navigation', async () =>
  (await import('~test/support/fake-navigation')).navigationModule()
)

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

const filters = defineUrlState({
  state: z.enum(['parked', 'failed', 'all']).default('parked'),
  kind: z.enum(['any', 'deposit', 'withdrawal']).default('any'),
  reference: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]*$/)
    .max(40)
    .default(''),
})

function Screen() {
  const state = useUrlState(filters)
  return (
    <>
      <FilterBar
        state={state}
        label="Filter transfers"
        selects={[
          {
            key: 'state',
            label: 'State',
            options: [
              { value: 'parked', label: 'Parked' },
              { value: 'failed', label: 'Failed' },
              { value: 'all', label: 'All' },
            ],
          },
          {
            key: 'kind',
            label: 'Kind',
            options: [
              { value: 'any', label: 'Any kind' },
              { value: 'deposit', label: 'Deposits' },
              { value: 'withdrawal', label: 'Withdrawals' },
            ],
          },
        ]}
        search={{
          key: 'reference',
          label: 'Reference',
          hint: 'A transfer id or a bank reference, in full.',
          invalidMessage: 'Use letters, digits and dashes only.',
        }}
      />
      <p data-testid="query">{fakeBrowser.search}</p>
    </>
  )
}

beforeEach(() => fakeBrowser.reset('/ops/transfers'))
afterEach(() => fakeBrowser.restore())

const field = () => screen.getByRole('textbox', { name: 'Reference' })

describe('FilterBar: the selects', () => {
  it('is a search landmark named for the screen, showing the values of the URL', () => {
    fakeBrowser.reset('/ops/transfers', 'state=failed')
    render(<Screen />)
    expect(
      screen.getByRole('search', { name: 'Filter transfers' })
    ).toBeVisible()
    expect(screen.getByRole('combobox', { name: 'State' })).toHaveTextContent(
      'Failed'
    )
    expect(screen.getByRole('combobox', { name: 'Kind' })).toHaveTextContent(
      'Any kind'
    )
  })

  it('changes the list at once, and goes back to the first page', async () => {
    fakeBrowser.reset('/ops/transfers', 'cursor=page-2')
    render(<Screen />)

    await userEvent.click(screen.getByRole('combobox', { name: 'Kind' }))
    await userEvent.click(
      await screen.findByRole('option', { name: 'Withdrawals' })
    )

    expect(fakeBrowser.search).toBe('kind=withdrawal')
  })

  it('leaves a default out of the URL', async () => {
    fakeBrowser.reset('/ops/transfers', 'state=all')
    render(<Screen />)

    await userEvent.click(screen.getByRole('combobox', { name: 'State' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Parked' }))

    expect(fakeBrowser.search).toBe('')
  })
})

describe('FilterBar: the field for an exact id or reference', () => {
  it('changes nothing while typing, and the list when sent', async () => {
    render(<Screen />)

    await userEvent.type(field(), 'ref-77')
    expect(fakeBrowser.search).toBe('')

    await userEvent.keyboard('{Enter}')
    expect(fakeBrowser.search).toBe('reference=ref-77')
  })

  it('sends with the search button too', async () => {
    render(<Screen />)
    await userEvent.type(field(), 'ref-78')
    await userEvent.click(
      screen.getByRole('button', { name: 'Find by reference' })
    )
    expect(fakeBrowser.search).toBe('reference=ref-78')
  })

  it('says what is wrong with a value the schema refuses, and sends nothing', async () => {
    render(<Screen />)

    await userEvent.type(field(), 'not a reference{Enter}')

    expect(field()).toHaveAccessibleDescription(
      expect.stringContaining('Use letters, digits and dashes only.')
    )
    expect(field()).toHaveAttribute('aria-invalid', 'true')
    expect(fakeBrowser.search).toBe('')
  })

  it('clears the reference with its own button', async () => {
    fakeBrowser.reset('/ops/transfers', 'reference=ref-1&cursor=page-2')
    render(<Screen />)
    expect(field()).toHaveValue('ref-1')

    await userEvent.click(
      screen.getByRole('button', { name: 'Clear reference' })
    )

    expect(field()).toHaveValue('')
    expect(fakeBrowser.search).toBe('')
    // The button is gone, so focus goes back to the field
    expect(screen.queryByRole('button', { name: 'Clear reference' })).toBeNull()
    expect(field()).toHaveFocus()
  })

  it('follows the URL when Back moves it', async () => {
    render(<Screen />)
    await userEvent.type(field(), 'ref-1{Enter}')
    await userEvent.clear(field())
    await userEvent.type(field(), 'ref-2{Enter}')
    expect(fakeBrowser.search).toBe('reference=ref-2')

    act(() => fakeBrowser.back())
    expect(field()).toHaveValue('ref-1')

    act(() => fakeBrowser.back())
    expect(field()).toHaveValue('')
  })
})

describe('FilterBar: clearing every filter', () => {
  it('is offered only while a filter is on, and goes back to the defaults', async () => {
    render(<Screen />)
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()

    act(() => fakeBrowser.push('/ops/transfers?state=all&reference=ref-1'))
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))

    expect(fakeBrowser.search).toBe('')
    expect(field()).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    // The button is gone, so focus goes to the first filter
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'State' })).toHaveFocus()
    )
  })
})
