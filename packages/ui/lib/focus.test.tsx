import { act, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { firstInvalidField, useFocusAfter } from './focus'

afterEach(() => {
  vi.useRealTimers()
})

/** A card whose button goes away once it is pressed, as Cancel order does. */
function Card() {
  const heading = useRef<HTMLHeadingElement>(null)
  const focusAfter = useFocusAfter()
  const [open, setOpen] = useState(true)
  return (
    <section>
      <h2 ref={heading} tabIndex={-1}>
        {open ? 'Open' : 'Cancelled'}
      </h2>
      {open && (
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            focusAfter(heading)
          }}
        >
          Cancel order
        </button>
      )}
    </section>
  )
}

/** A form whose fields learn they are invalid only after the answer. */
function Form({ invalid }: { invalid: string[] }) {
  const form = useRef<HTMLFormElement>(null)
  const focusAfter = useFocusAfter()
  const [errors, setErrors] = useState<string[]>([])
  return (
    <form ref={form}>
      {['name', 'amount'].map((name) => (
        <input
          key={name}
          aria-label={name}
          aria-invalid={errors.includes(name) || undefined}
        />
      ))}
      <button
        type="button"
        onClick={() => {
          setErrors(invalid)
          focusAfter(() => firstInvalidField(form.current))
        }}
      >
        Send
      </button>
    </form>
  )
}

/** A heading that only arrives with the data, a render or two later. */
function Later() {
  const focusAfter = useFocusAfter()
  const [loaded, setLoaded] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => focusAfter(() => document.getElementById('done'))}
      >
        Convert
      </button>
      <button type="button" onClick={() => setLoaded(true)}>
        Arrive
      </button>
      {loaded && (
        <h2 id="done" tabIndex={-1}>
          Done
        </h2>
      )}
    </>
  )
}

describe('useFocusAfter', () => {
  it('moves focus to the heading once the pressed button is gone', () => {
    render(<Card />)
    const button = screen.getByRole('button', { name: 'Cancel order' })
    button.focus()
    act(() => button.click())
    expect(screen.getByRole('heading', { name: 'Cancelled' })).toHaveFocus()
    expect(document.body).not.toHaveFocus()
  })

  it('moves focus to the first field marked invalid after the answer', () => {
    render(<Form invalid={['amount', 'name']} />)
    act(() => screen.getByRole('button', { name: 'Send' }).click())
    // The first in the page, not the first in the list of errors
    expect(screen.getByRole('textbox', { name: 'name' })).toHaveFocus()
  })

  it('leaves focus where it is when nothing is invalid', () => {
    render(<Form invalid={[]} />)
    const send = screen.getByRole('button', { name: 'Send' })
    send.focus()
    act(() => send.click())
    expect(send).toHaveFocus()
  })

  it('waits for a target that renders later', () => {
    render(<Later />)
    act(() => screen.getByRole('button', { name: 'Convert' }).click())
    act(() => screen.getByRole('button', { name: 'Arrive' }).click())
    expect(screen.getByRole('heading', { name: 'Done' })).toHaveFocus()
  })

  it('gives up on a target that never comes, so focus does not jump much later', () => {
    vi.useFakeTimers()
    render(<Later />)
    act(() => screen.getByRole('button', { name: 'Convert' }).click())
    act(() => vi.advanceTimersByTime(10_000))
    const arrive = screen.getByRole('button', { name: 'Arrive' })
    arrive.focus()
    act(() => arrive.click())
    expect(arrive).toHaveFocus()
  })
})

describe('firstInvalidField', () => {
  it('finds the first control marked invalid, or nothing', () => {
    const { container } = render(
      <div>
        <input aria-label="a" />
        <select aria-label="b" aria-invalid="true" />
        <input aria-label="c" aria-invalid="true" />
      </div>
    )
    expect(firstInvalidField(container)).toBe(
      screen.getByRole('combobox', { name: 'b' })
    )
    expect(firstInvalidField(null)).toBeNull()
  })

  it('finds a group marked invalid, such as a set of radio buttons', () => {
    const { container } = render(
      <div role="radiogroup" aria-label="exposed" aria-invalid="true">
        <input type="radio" aria-label="yes" />
      </div>
    )
    expect(firstInvalidField(container)).toBe(
      screen.getByRole('radio', { name: 'yes' })
    )
  })
})
