import { AuthCard, NoPasswordsInDemo } from '~components/auth/AuthCard'
import { ForgotPasswordForm } from '~components/auth/ForgotPasswordForm'
import { FORGOT_PASSWORD_PATH } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'

export const metadata = getMeta({
  title: 'Forgot your password?',
  path: FORGOT_PASSWORD_PATH,
  noIndex: true,
})

export default function ForgotPasswordPage() {
  if (demoMode()) return <NoPasswordsInDemo />
  return (
    <AuthCard
      title="Forgot your password?"
      description="We send you a link to set a new one."
    >
      <ForgotPasswordForm />
    </AuthCard>
  )
}
