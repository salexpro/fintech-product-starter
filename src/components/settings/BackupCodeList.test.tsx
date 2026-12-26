import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BackupCodeList } from './BackupCodeList'

const CODES = Array.from({ length: 10 }, (_, index) => `AAAA${index}-BBBBB`)

// The codes are on this screen and nowhere else, so nobody should lose them
// with a reload or a click next to them.

const confirm = vi.fn<(question?: string) => boolean>()
/** What the router of the app would do with a click on a link. */
const followed = vi.fn((event: React.MouseEvent) => event.preventDefault())

function show(onSaved = vi.fn()) {
  render(
    <>
      <a href="/app" onClick={followed}>
        Home
      </a>
      <a href="/app" target="_blank" rel="noreferrer" onClick={followed}>
        Home in another tab
      </a>
      <a href={window.location.pathname} onClick={followed}>
        This page
      </a>
      <a href="mailto:support@example.org" onClick={followed}>
        Contact support
      </a>
      <BackupCodeList codes={CODES} onSaved={onSaved} />
    </>
  )
  return onSaved
}
/** Whether the browser would ask before a reload. */
const asksBeforeReload = () =>
  !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
const press = (name: string) =>
  userEvent.click(screen.getByRole('link', { name }))

beforeEach(() => {
  confirm.mockReset().mockReturnValue(false)
  followed.mockClear()
  vi.stubGlobal('confirm', confirm)
})
afterEach(() => vi.unstubAllGlobals())

describe('leaving while new backup codes are on the screen', () => {
  it('is asked about by the browser on a reload, until they are saved', async () => {
    const onSaved = show()
    expect(asksBeforeReload()).toBe(true)
    await userEvent.click(
      screen.getByRole('button', { name: 'I have saved them' })
    )
    expect(onSaved).toHaveBeenCalledOnce()
    expect(asksBeforeReload()).toBe(false)
  })

  it('is asked about before a link inside the app is followed', async () => {
    show()
    await press('Home')
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('we cannot show them again')
    )
    expect(followed).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    await press('Home')
    expect(followed).toHaveBeenCalledOnce()
    // Asked once, also when the link turns out to load a page
    expect(asksBeforeReload()).toBe(false)
  })

  it('is no question where the codes stay on the screen', async () => {
    show()
    for (const name of [
      'Home in another tab',
      'This page',
      'Contact support',
    ]) {
      await press(name)
    }
    expect(followed).toHaveBeenCalledTimes(3)
    expect(confirm).not.toHaveBeenCalled()
    expect(asksBeforeReload()).toBe(true)
  })
})
