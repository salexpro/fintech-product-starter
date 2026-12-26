import { NoPasswordsInDemo } from '~components/auth/AuthCard'
import { NewPasswordForm } from '~components/auth/NewPasswordForm'
import { NEW_PASSWORD_PATH } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getRouteRuntime } from '~server/http/runtime'

export const metadata = getMeta({
  title: 'Set a new password',
  path: NEW_PASSWORD_PATH,
  noIndex: true,
})

export default function NewPasswordPage() {
  if (demoMode()) return <NoPasswordsInDemo />
  return <NewPasswordForm holdHours={getRouteRuntime().recoveryHoldHours} />
}
