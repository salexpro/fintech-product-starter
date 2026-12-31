'use client'

import { ShieldAlert, ShieldCheck } from 'lucide-react'

import { Badge } from '@acme/ui'
import { useMe } from '~components/auth/use-me'

/**
 * Whether an authenticator app is on. The page knows it from when it was
 * drawn. An app that was turned on since is on before its backup codes are
 * saved, and until then the page is not drawn again (AuthenticatorSetupFlow).
 */
export function AuthenticatorBadge({ enrolled }: { enrolled: boolean }) {
  const { data } = useMe()
  return enrolled || data?.user.twoFactorEnabled ? (
    <Badge tone="success">
      <ShieldCheck aria-hidden />
      On
    </Badge>
  ) : (
    <Badge tone="warning">
      <ShieldAlert aria-hidden />
      Off
    </Badge>
  )
}
