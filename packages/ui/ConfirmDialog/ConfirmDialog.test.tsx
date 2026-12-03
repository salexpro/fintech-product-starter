import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { ConfirmDialog, type ConfirmDialogProps } from './ConfirmDialog'

/** Opened from state by a button of the page, as the app opens it. */
function Page(props: Partial<ConfirmDialogProps>) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Remove address
      </button>
      <ConfirmDialog
        title="Remove this address?"
        confirmLabel="Remove"
        onConfirm={() => undefined}
        {...props}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  )
}

const opener = () => screen.getByRole('button', { name: 'Remove address' })

async function openFromButton() {
  const user = userEvent.setup()
  render(<Page />)
  await user.click(opener())
  await screen.findByRole('dialog', { name: 'Remove this address?' })
  return user
}

describe('ConfirmDialog', () => {
  it('gives focus back to the button that opened it, after Cancel', async () => {
    const user = await openFromButton()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(opener()).toHaveFocus())
  })

  it('gives focus back after Escape', async () => {
    const user = await openFromButton()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(opener()).toHaveFocus())
  })

  it('gives focus back after the action is confirmed', async () => {
    const user = await openFromButton()
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(opener()).toHaveFocus())
  })

  it('says when it has gone, before focus goes back, and lets the caller move focus', async () => {
    const onCloseAutoFocus = vi.fn((event: Event) => {
      // The dialog is gone by now
      expect(screen.queryByRole('dialog')).toBeNull()
      event.preventDefault()
      document.getElementById('elsewhere')?.focus()
    })
    const user = userEvent.setup()
    render(
      <>
        <button type="button" id="elsewhere">
          Elsewhere
        </button>
        <Page onCloseAutoFocus={onCloseAutoFocus} />
      </>
    )
    await user.click(opener())
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledOnce())
    expect(screen.getByRole('button', { name: 'Elsewhere' })).toHaveFocus()
  })
})

describe('ConfirmDialog: a second press', () => {
  /**
   * A dialog still on screen after its confirm went through, as it is
   * while it animates out: the parent is slow to close it.
   */
  const lingering = (open: boolean, onConfirm: () => Promise<void>) => (
    <ConfirmDialog
      title="Remove this address?"
      confirmLabel="Remove"
      onConfirm={onConfirm}
      open={open}
      onOpenChange={() => undefined}
    />
  )
  const confirm = () => screen.getByRole('button', { name: 'Remove' })

  it('keeps the confirm button locked after a confirm that went through, until it opens again', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn(async () => undefined)
    const { rerender } = render(lingering(true, onConfirm))

    await user.click(confirm())
    await waitFor(() => expect(confirm()).toBeDisabled())
    await user.click(confirm())
    expect(onConfirm).toHaveBeenCalledTimes(1)

    // Closed and opened again: a new decision
    rerender(lingering(false, onConfirm))
    rerender(lingering(true, onConfirm))
    await waitFor(() => expect(confirm()).toBeEnabled())
    await user.click(confirm())
    expect(onConfirm).toHaveBeenCalledTimes(2)
  })

  it('opens the button again after a confirm that failed', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn(async () => {
      throw new Error('No')
    })
    render(lingering(true, onConfirm))

    await user.click(confirm())
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(confirm()).toBeEnabled()
    await user.click(confirm())
    expect(onConfirm).toHaveBeenCalledTimes(2)
  })
})

describe('ConfirmDialog: the message of a failure', () => {
  it('stops showing a failure once its message is null, and falls back to its own words for none', async () => {
    const user = userEvent.setup()
    const onConfirm = async () => {
      throw new Error('No')
    }
    const { rerender } = render(
      <Page onConfirm={onConfirm} errorMessage="Choose why." />
    )
    await user.click(opener())
    await user.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose why.')

    // The caller's message no longer applies: nothing is said
    rerender(<Page onConfirm={onConfirm} errorMessage={null} />)
    expect(screen.queryByRole('alert')).toBeNull()

    // No message from the caller at all: the dialog's own words
    rerender(<Page onConfirm={onConfirm} />)
    expect(screen.getByRole('alert')).toHaveTextContent(
      'That did not go through. Try again.'
    )
  })
})
