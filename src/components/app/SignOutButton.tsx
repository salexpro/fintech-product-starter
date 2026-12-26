'use client'

import { useQueryClient } from '@tanstack/react-query'
import { LogOut } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@acme/ui'
import { authClient } from '~lib/auth/auth-client'
import { SIGN_IN_PATH } from '~lib/auth/paths'
import { stepUpStore } from '~lib/auth/step-up-store'

/**
 * Ends the session and forgets everything this tab knew about it, then
 * opens `to`: sign-in, or in demo mode the demo page.
 */
export function SignOutButton({
  to = SIGN_IN_PATH,
  variant = 'ghost',
}: {
  to?: string
  /** `ghost` in a bar, `outline` where it stands alone. */
  variant?: 'ghost' | 'outline'
}) {
  const queryClient = useQueryClient()
  const [leaving, setLeaving] = useState(false)

  const signOut = async () => {
    setLeaving(true)
    await authClient.signOut()
    stepUpStore.clear()
    queryClient.clear()
    // A full load, so nothing rendered for this person stays on screen
    window.location.assign(to)
  }

  return (
    <Button
      variant={variant}
      size={variant === 'ghost' ? 'sm' : 'md'}
      loading={leaving}
      onClick={signOut}
    >
      <LogOut aria-hidden />
      Sign out
    </Button>
  )
}
