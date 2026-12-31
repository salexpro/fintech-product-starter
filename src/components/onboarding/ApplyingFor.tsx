'use client'

import { ArrowRight } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'

import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  useFocusAfter,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'

/**
 * The first question of onboarding: who the account is for. A person
 * goes on here, and a business has a page of its own. Asking changes
 * nothing. The first save decides, which for a business is the first Next,
 * and it cannot be undone, which the card says.
 */
export function ApplyingFor({ children }: { children: ReactNode }) {
  const [myself, setMyself] = useState(false)
  const rest = useRef<HTMLDivElement>(null)
  const focusAfter = useFocusAfter()
  if (myself) {
    return (
      <div ref={rest} tabIndex={-1} className="outline-none">
        {children}
      </div>
    )
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Who is this account for?</CardTitle>
        <CardDescription>
          An account is for one or the other, and cannot change once you have
          started an application. For both, use two sign-ins.
        </CardDescription>
      </CardHeader>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          onClick={() => {
            setMyself(true)
            focusAfter(rest)
          }}
        >
          For myself
        </Button>
        <Button asChild variant="outline">
          <Link href="/app/business">
            For a business
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      </div>
    </Card>
  )
}
