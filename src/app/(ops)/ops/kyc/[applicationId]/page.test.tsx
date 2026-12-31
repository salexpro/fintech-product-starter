import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The page of one identity review takes an id the API takes, and
// answers 404 for any other, before it asks for anything.

const access = vi.hoisted(() => ({ permissions: [] as string[] }))
const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  })
)

vi.mock('next/navigation', () => ({ notFound }))
vi.mock('~server/pages/access', () => ({
  getPageAccess: async () => ({
    status: 'ready',
    session: { user: { id: 'user_1', name: 'Riley Reviewer' } },
    permissions: access.permissions,
  }),
}))
// What it reads before it is drawn runs on the server alone
vi.mock('~server/pages/ask', () => ({ asks: async () => null }))
vi.mock('~components/ops/OpsData', () => ({
  OpsData: ({ children }: { children: ReactNode }) => children,
}))
// It reads the application from the API on mount
vi.mock('~components/ops/kyc/KycDetail', () => ({
  KycDetail: ({ applicationId }: { applicationId: string }) => (
    <p>application {applicationId}</p>
  ),
}))

import IdentityReviewPage from './page'

const ID = '5e1c7a90-2b44-4c1d-8e6f-000000000001'

const open = (applicationId: string) =>
  IdentityReviewPage({ params: Promise.resolve({ applicationId }) })

beforeEach(() => {
  access.permissions = ['ops:console:access', 'ops:kyc:read']
  notFound.mockClear()
})

describe('the page of one identity review', () => {
  it('shows the application of an id the API takes, in its plain form', async () => {
    render((await open(ID.toUpperCase()))!)
    expect(screen.getByText(`application ${ID}`)).toBeVisible()
  })

  it.each([
    ['text that is no id', 'not-an-id'],
    [
      'the shape of a UUID that no UUID has',
      '5e1c7a90-2b44-0c1d-0e6f-000000000004',
    ],
  ])('answers 404 for %s', async (_, applicationId) => {
    await expect(open(applicationId)).rejects.toThrow('NEXT_NOT_FOUND')
    expect(notFound).toHaveBeenCalledTimes(1)
  })

  it('says a role without the permission may not read it', async () => {
    access.permissions = ['ops:console:access']
    render((await open(ID))!)
    expect(screen.queryByText(`application ${ID}`)).toBeNull()
  })
})
