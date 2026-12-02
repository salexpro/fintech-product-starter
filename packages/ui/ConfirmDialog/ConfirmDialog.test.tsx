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
