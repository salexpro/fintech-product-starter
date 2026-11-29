import { redirect } from 'next/navigation'

/** The console starts at its first screen. The queues arrive later. */
export default function OpsPage() {
  redirect('/ops/users')
}
