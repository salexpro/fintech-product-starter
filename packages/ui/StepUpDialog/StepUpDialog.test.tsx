import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { StepUpDialog, type StepUpDialogProps } from './StepUpDialog'

function Prompt(props: Partial<StepUpDialogProps>) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <p>{open ? 'open' : 'closed'}</p>
      <StepUpDialog
        onVerify={async () => undefined}
        {...props}
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          props.onOpenChange?.(next)
        }}
      />
    </>
  )
}

const code = () => screen.getByLabelText('Authenticator code')

/** A promise the test settles by hand. */
function deferred() {
  let resolve: () => void = () => {}
  let reject: (error: Error) => void = () => {}
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

describe('StepUpDialog', () => {
  it('is a named dialog that says what to do, with the code field focused', async () => {
    render(<Prompt description="Enter the code to change a role." />)
    const dialog = screen.getByRole('dialog', { name: 'Verify it is you' })
    expect(dialog).toHaveAccessibleDescription(
      'Enter the code to change a role.'
    )
    await waitFor(() => expect(code()).toHaveFocus())
  })

  it('names the payment, and reads out who it goes to before how to verify', async () => {
    render(
      <Prompt
        title="Send 5.00 ACUSD"
        details={
          <dl>
            <dt>To</dt>
            <dd>My wallet, 0x600d...0001</dd>
          </dl>
        }
        description="Enter the code to approve this and nothing else."
      />
    )
    const dialog = screen.getByRole('dialog', { name: 'Send 5.00 ACUSD' })
    expect(dialog).toHaveAccessibleDescription(
      'To My wallet, 0x600d...0001 Enter the code to approve this and nothing else.'
    )
    const payee = screen.getByText('My wallet, 0x600d...0001')
    expect(
      payee.compareDocumentPosition(code()) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    await waitFor(() => expect(code()).toHaveFocus())
  })

  it('sends the code as soon as the last digit is in, then closes', async () => {
    const onVerify = vi.fn(async () => undefined)
    render(<Prompt onVerify={onVerify} />)

    await userEvent.type(code(), '418207')

    expect(onVerify).toHaveBeenCalledExactlyOnceWith('418207')
    await waitFor(() => expect(screen.getByText('closed')).toBeInTheDocument())
  })

  it('keeps Verify off until the code is complete', async () => {
    const onVerify = vi.fn(async () => undefined)
    render(<Prompt onVerify={onVerify} />)
    const verify = screen.getByRole('button', { name: 'Verify' })

    expect(verify).toBeDisabled()
    await userEvent.type(code(), '41820')
    expect(verify).toBeDisabled()
    await userEvent.keyboard('{Enter}')
    expect(onVerify).not.toHaveBeenCalled()
  })

  it('stays open and cannot be closed while the check runs', async () => {
    const check = deferred()
    const onOpenChange = vi.fn()
    render(
      <Prompt onVerify={() => check.promise} onOpenChange={onOpenChange} />
    )

    await userEvent.type(code(), '418207')

    const verify = screen.getByRole('button', { name: 'Verify' })
    expect(verify).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    await userEvent.keyboard('{Escape}')
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('open')).toBeInTheDocument()

    check.resolve()
    await waitFor(() => expect(screen.getByText('closed')).toBeInTheDocument())
  })

  it('does not send a second check while the first one runs', async () => {
    const check = deferred()
    const onVerify = vi.fn(() => check.promise)
    render(<Prompt onVerify={onVerify} />)

    await userEvent.type(code(), '418207')
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }))
    await userEvent.keyboard('{Enter}')

    expect(onVerify).toHaveBeenCalledOnce()
    check.resolve()
  })

  it('shows a wrong code as an error, clears the field and stays open', async () => {
    const onVerify = vi.fn(async () => {
      throw new Error('STEP_UP_FAILED')
    })
    render(<Prompt onVerify={onVerify} />)

    await userEvent.type(code(), '000000')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('That code is not right')
    expect(code()).toHaveValue('')
    expect(code()).toHaveAttribute('aria-invalid', 'true')
    expect(code()).toHaveAccessibleDescription(/That code is not right/)
    expect(screen.getByText('open')).toBeInTheDocument()
    // Never a word of the raw error
    expect(screen.queryByText(/STEP_UP_FAILED/)).toBeNull()
  })

  it('lets the caller word the error', async () => {
    render(
      <Prompt
        onVerify={async () => {
          throw new Error('replayed')
        }}
        describeError={() =>
          'That code was already used. Wait for the next one.'
        }
      />
    )
    await userEvent.type(code(), '418207')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That code was already used. Wait for the next one.'
    )
  })

  it('clears the error when the person starts typing again, and accepts the next code', async () => {
    const onVerify = vi
      .fn<(code: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('wrong'))
      .mockResolvedValueOnce(undefined)
    render(<Prompt onVerify={onVerify} />)

    await userEvent.type(code(), '000000')
    await screen.findByRole('alert')
    await userEvent.type(code(), '4')
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.type(code(), '18207')

    expect(onVerify).toHaveBeenLastCalledWith('418207')
    await waitFor(() => expect(screen.getByText('closed')).toBeInTheDocument())
  })

  it('closes on Cancel without checking anything', async () => {
    const onVerify = vi.fn(async () => undefined)
    render(<Prompt onVerify={onVerify} />)
    await userEvent.type(code(), '418')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('closed')).toBeInTheDocument()
    expect(onVerify).not.toHaveBeenCalled()
  })

  it('says so when the person has nothing to verify with', () => {
    render(<Prompt state="unavailable" />)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Set up an authenticator app first'
    )
    expect(screen.queryByLabelText('Authenticator code')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Verify' })).toBeNull()
  })

  it('moves the focus to the code field once it knows the person can verify', async () => {
    const { rerender } = render(
      <StepUpDialog
        open
        onOpenChange={() => {}}
        onVerify={async () => undefined}
        state="loading"
      />
    )
    expect(screen.queryByLabelText('Authenticator code')).toBeNull()

    rerender(
      <StepUpDialog
        open
        onOpenChange={() => {}}
        onVerify={async () => undefined}
        state="ready"
      />
    )
    await waitFor(() => expect(code()).toHaveFocus())
  })

  it('waits while it learns how the person can verify', () => {
    render(<Prompt state="loading" />)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Verify' })).toBeDisabled()
  })
})

describe('StepUpDialog, opened from state by a button', () => {
  function Page() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Withdraw
        </button>
        <StepUpDialog
          open={open}
          onOpenChange={setOpen}
          onVerify={async () => undefined}
        />
      </>
    )
  }

  const opener = () => screen.getByRole('button', { name: 'Withdraw' })

  it('gives focus back to that button after Cancel', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await user.click(opener())
    await waitFor(() => expect(code()).toHaveFocus())
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(opener()).toHaveFocus())
  })

  it('gives focus back after Escape', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await user.click(opener())
    await waitFor(() => expect(code()).toHaveFocus())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(opener()).toHaveFocus())
  })

  it('gives focus back once the code is verified', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await user.click(opener())
    await waitFor(() => expect(code()).toHaveFocus())
    await user.type(code(), '418207')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(opener()).toHaveFocus())
  })
})

describe('StepUpDialog, with help under the code field', () => {
  /** A stand-in for something that knows the code, as the demo does. */
  const help = ({ fill }: { fill: (code: string) => void }) => (
    <div>
      <p>Your code is 482 913</p>
      <button type="button" onClick={() => fill('482 913')}>
        Use this code
      </button>
    </div>
  )

  it('shows it inside the dialog, under the field', () => {
    render(<Prompt codeHelp={help} />)
    const dialog = screen.getByRole('dialog', { name: 'Verify it is you' })
    const button = screen.getByRole('button', { name: 'Use this code' })
    expect(dialog).toContainElement(button)
    expect(
      code().compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('fills the field and gives the focus to Verify, sending nothing yet', async () => {
    const onVerify = vi.fn(async () => undefined)
    const user = userEvent.setup()
    render(<Prompt codeHelp={help} onVerify={onVerify} />)
    await user.click(screen.getByRole('button', { name: 'Use this code' }))
    expect(code()).toHaveValue('482913')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Verify' })).toHaveFocus()
    )
    expect(onVerify).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(onVerify).toHaveBeenCalledExactlyOnceWith('482913')
  })

  it('can be reached and pressed by keyboard while the dialog is open', async () => {
    const onVerify = vi.fn(async () => undefined)
    const user = userEvent.setup()
    render(<Prompt codeHelp={help} onVerify={onVerify} />)
    await waitFor(() => expect(code()).toHaveFocus())
    await user.tab()
    expect(screen.getByRole('button', { name: 'Use this code' })).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Verify' })).toHaveFocus()
    )
    await user.keyboard('{Enter}')
    expect(onVerify).toHaveBeenCalledExactlyOnceWith('482913')
  })

  it('clears an error when it fills the field', async () => {
    const user = userEvent.setup()
    render(
      <Prompt
        codeHelp={help}
        onVerify={async () => {
          throw new Error('Refused')
        }}
      />
    )
    await user.type(code(), '000000')
    expect(await screen.findByRole('alert')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Use this code' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('is not there until the person can verify', () => {
    const { rerender } = render(
      <StepUpDialog
        open
        onOpenChange={() => {}}
        onVerify={async () => undefined}
        state="loading"
        codeHelp={help}
      />
    )
    expect(screen.queryByRole('button', { name: 'Use this code' })).toBeNull()
    rerender(
      <StepUpDialog
        open
        onOpenChange={() => {}}
        onVerify={async () => undefined}
        state="unavailable"
        codeHelp={help}
      />
    )
    expect(screen.queryByRole('button', { name: 'Use this code' })).toBeNull()
  })
})

describe('StepUpDialog, with a passkey', () => {
  it('asks for no code from someone who has only the passkey', async () => {
    const onUsePasskey = vi.fn(async () => {
      throw new Error('closed')
    })
    render(
      <Prompt
        onUsePasskey={onUsePasskey}
        codeField={false}
        codeHelp={() => 'Help'}
      />
    )
    expect(screen.queryByLabelText('Authenticator code')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Verify' })).toBeNull()
    expect(screen.queryByText('or')).toBeNull()
    expect(screen.queryByText('Help')).toBeNull()
    await userEvent.click(button())
    await screen.findByRole('alert')
    await waitFor(() => expect(button()).toHaveFocus())
  })

  const button = () => screen.getByRole('button', { name: 'Use a passkey' })

  it('offers it first, with the focus on it, and closes once it is confirmed', async () => {
    const onUsePasskey = vi.fn(async () => undefined)
    const onVerify = vi.fn(async () => undefined)
    render(<Prompt onUsePasskey={onUsePasskey} onVerify={onVerify} />)
    await waitFor(() => expect(button()).toHaveFocus())
    expect(
      button().compareDocumentPosition(code()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    await userEvent.keyboard('{Enter}')

    expect(onUsePasskey).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.getByText('closed')).toBeInTheDocument())
    expect(onVerify).not.toHaveBeenCalled()
  })

  it('cannot be closed or answered with a code while the passkey is checked', async () => {
    const check = deferred()
    const onVerify = vi.fn(async () => undefined)
    render(<Prompt onUsePasskey={() => check.promise} onVerify={onVerify} />)
    await userEvent.click(button())
    expect(button()).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    await userEvent.type(code(), '418207')
    expect(onVerify).not.toHaveBeenCalled()
    check.resolve()
    await waitFor(() => expect(screen.getByText('closed')).toBeInTheDocument())
  })

  it('stays open when it fails, says why, and moves to the code', async () => {
    render(
      <Prompt
        onUsePasskey={async () => {
          throw new Error('closed')
        }}
        describeError={() => 'The passkey prompt was closed.'}
      />
    )
    await userEvent.click(button())
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The passkey prompt was closed.'
    )
    await waitFor(() => expect(code()).toHaveFocus())
    // The code is not what was wrong
    expect(code()).not.toHaveAttribute('aria-invalid', 'true')
    await userEvent.type(code(), '418207')
    await waitFor(() => expect(screen.getByText('closed')).toBeInTheDocument())
  })
})
