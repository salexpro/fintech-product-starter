import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { AttentionItem } from './attention'
import { AttentionList } from './AttentionList'

const NOW = new Date('2026-03-02T12:00:00.000Z')

const item = (patch: Partial<AttentionItem> = {}): AttentionItem => ({
  id: 'holds',
  name: 'Holds',
  why: 'A check stopped these payments. Release or reject them.',
  count: 4,
  since: new Date('2026-03-01T06:00:00.000Z'),
  urgency: 'urgent',
  href: '/ops/holds',
  ...patch,
})

const show = (...items: AttentionItem[]) =>
  render(<AttentionList items={items} now={NOW} />)

const lines = () => within(screen.getByRole('list')).getAllByRole('link')

describe('AttentionList', () => {
  it('says in each line what waits, how many, since when, and leads to it', () => {
    show(item())
    const [line] = lines()
    expect(line).toHaveAttribute('href', '/ops/holds')
    expect(line).toHaveTextContent(/^Holds/)
    expect(line).toHaveTextContent('A check stopped these payments.')
    expect(line).toHaveTextContent('Urgent')
    // A column has the number alone. The words are for a screen reader
    expect(line).toHaveTextContent('4 waiting')
    expect(line).toHaveTextContent('The oldest: 30 hours')
    // The same in a few words, for a phone
    expect(line).toHaveTextContent('4 waiting, oldest 30 hours')
  })

  it('keeps the order it is given', () => {
    show(
      item({ id: 'a', name: 'Dead events' }),
      item({ id: 'b', name: 'Approvals' }),
      item({ id: 'c', name: 'Holds' })
    )
    expect(
      lines().map((line) => line.firstElementChild?.firstChild?.textContent)
    ).toEqual(['Dead events', 'Approvals', 'Holds'])
  })

  it('marks what is urgent in words, and leaves the rest without a mark', () => {
    show(
      item({ id: 'a', urgency: 'now' }),
      item({ id: 'b', urgency: 'urgent' }),
      item({ id: 'c', urgency: 'waiting' })
    )
    const [now, urgent, waiting] = lines()
    expect(within(now).getAllByText('Now')).not.toHaveLength(0)
    expect(within(urgent).getAllByText('Urgent')).not.toHaveLength(0)
    expect(within(waiting).queryByText(/Now|Urgent/)).toBeNull()
  })

  it('says neither how many nor since when where nothing does', () => {
    show(item({ count: null, since: null, why: 'None has come for 36 hours.' }))
    const [line] = lines()
    expect(line).not.toHaveTextContent('waiting')
    expect(line).not.toHaveTextContent(/oldest/i)
    // So the phone gets the reason instead
    expect(
      within(line).getAllByText('None has come for 36 hours.')
    ).toHaveLength(2)
  })

  it('reads as a sentence on a phone when the oldest has just come', () => {
    show(item({ count: 1, since: new Date(+NOW - 5_000) }))
    expect(lines()[0]).toHaveTextContent('1 waiting, oldest just now')
  })

  it('says so when nothing needs attention', () => {
    show()
    const list = screen.getByRole('region', { name: 'Needs attention' })
    expect(list).toHaveTextContent('Nothing needs attention')
    // No columns, so no names of them
    expect(within(list).queryByText('Oldest')).toBeNull()
    expect(within(list).queryByRole('list')).toBeNull()
    expect(within(list).queryByRole('link')).toBeNull()
  })
})
