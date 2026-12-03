import Link from 'next/link'
import { MapPinOff } from 'lucide-react'

import { Button, EmptyState } from '@acme/ui'

export default function NotFound() {
  return (
    <main className="grid min-h-frame place-items-center px-4">
      <EmptyState
        icon={<MapPinOff />}
        title="This page does not exist"
        description="The link may be old, or the address may have a typo."
        action={
          <Button asChild variant="outline">
            <Link href="/">Go to the home page</Link>
          </Button>
        }
      />
    </main>
  )
}
