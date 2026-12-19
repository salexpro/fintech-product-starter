import Link from 'next/link'
import { MapPinOff } from 'lucide-react'

import { Button, EmptyState } from '@acme/ui'

export default function NotFound() {
  return (
    <main id="main" className="grid min-h-frame place-items-center px-4">
      <EmptyState
        icon={<MapPinOff />}
        title={
          // All the page holds, so its title is the page's heading
          <span role="heading" aria-level={1}>
            This page does not exist
          </span>
        }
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
