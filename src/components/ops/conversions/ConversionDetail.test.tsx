import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  configure,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveRegion } from '@acme/ui'
import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { meQueryKey } from '~components/auth/use-me'
import type { Me } from '~lib/api/types'

import { ConversionDetail } from './ConversionDetail'
import {
  opsConversionQueryOptions,
  type OpsConversion,
} from './conversions-query'

// Radix asks the browser for these, and the test DOM does not have them
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})

configure({ defaultIgnore: 'script, style, [data-slot="live-region"] *' })

const never = () => new Promise<Response>(() => {})
const fetchMock = vi.fn<typeof fetch>(never)
vi.stubGlobal('fetch', fetchMock)

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(never)
})

const ID = '7a9f8a52-4c11-4f7e-9d0a-2a7e5c1d3b64'

const stuck: OpsConversion = {
  id: ID,
  customerId: 'c0ffee00-0000-4000-8000-000000000001',
  customerName: 'Jordan Lee',
  direction: 'mint',
  usdAmount: '250.00',
  acusdAmount: '250.000000',
  state: 'submitted',
  reasonCode: null,
  attempt: 1450,
  nextAttemptAt: '2026-03-03T09:00:00.000Z',
  pollingSince: '2026-03-02T09:00:00.000Z',
  pollingEndsAt: '2026-03-03T09:00:00.000Z',
  stuck: 'polling_ended',
  createdAt: '2026-03-02T08:59:58.000Z',
  updatedAt: '2026-03-03T09:00:00.000Z',
  version: 1452,
  issuerReference: 'mock_iss_1',
  customer: {
    id: 'c0ffee00-0000-4000-8000-000000000001',
    userId: 'user_jordan',
    name: 'Jordan Lee',
    email: 'jordan.lee@example.org',
    status: 'active',
  },
  timeline: [
    {
      id: '1',
      state: 'locked',
      at: '2026-03-02T08:59:58.000Z',
      title: 'Requested',
      tone: 'done',
    },
    {
      id: '2',
      state: 'submitted',
      at: '2026-03-02T09:00:00.000Z',
      title: 'Taken by the issuer',
      tone: 'current',
    },
  ],
  postings: [],
  auditTrail: null,
  events: [],
  actions: { pollAgain: { allowed: true } },
}

const pollingAgain: OpsConversion = {
  ...stuck,
  pollingSince: '2026-03-04T10:00:00.000Z',
  pollingEndsAt: '2026-03-05T10:00:00.000Z',
  stuck: null,
  version: 1453,
  actions: {
    pollAgain: {
      allowed: false,
      reason: 'CONVERSION_STILL_POLLED',
      message:
        'The issuer is still asked about this conversion. That stops in 1 day.',
    },
  },
}

const me = (roles: Role[]): Me => ({
  user: {
    id: 'user_morgan',
    name: 'Morgan Diaz',
    email: 'morgan.diaz@example.org',
    twoFactorEnabled: true,
  },
  roles,
  permissions: permissionsFor(roles),
  credentialKind: 'session',
  sessionExpiresAt: '2030-01-01T00:00:00.000Z',
  stepUpEnforced: true,
})

function renderDetail(conversion: OpsConversion, viewer = me(['ops_admin'])) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  client.setQueryData(meQueryKey, viewer)
  client.setQueryData(opsConversionQueryOptions(ID).queryKey, conversion)
  return render(
    <QueryClientProvider client={client}>
      <LiveRegion>
        <ConversionDetail conversionId={ID} />
      </LiveRegion>
    </QueryClientProvider>
  )
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
    },
  })

const askButton = () =>
  screen.getByRole('button', { name: 'Ask the issuer again' })

async function askWith(note: string) {
  await userEvent.click(askButton())
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('combobox', { name: /Why/ }))
  await userEvent.click(await screen.findByRole('option', { name: note }))
  await userEvent.click(
    within(dialog).getByRole('button', { name: 'Ask again' })
  )
}

describe('ConversionDetail', () => {
  it('says what it is, how much and whose, why it is stuck and where it stands with the issuer', () => {
    renderDetail(stuck)
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Conversion of \$250\.00 to ACUSD, Jordan Lee$/
    )
    expect(screen.getByText('Past its time')).toBeVisible()
    expect(
      screen.getByText(
        'It is still open at the issuer, and nothing asks about it any more. It waits for a person.'
      )
    ).toBeVisible()
    const terms = screen.getByRole('region', { name: 'Conversion' })
    expect(terms).toHaveTextContent(/From\$250\.00To250\.00 ACUSD/)
    expect(
      screen.getByRole('button', {
        name: "Copy the issuer's reference mock_iss_1",
      })
    ).toBeVisible()
    expect(
      screen.getByText('Your role does not read the audit log.')
    ).toBeVisible()
    expect(
      screen.getByText('It has moved no money in the ledger.')
    ).toBeVisible()
  })

  it('goes by the name of a business, with the person who applied beside it', () => {
    renderDetail({ ...stuck, customerName: 'Harbour Goods' })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /, Harbour Goods$/
    )
    expect(screen.getByRole('region', { name: 'Customer' })).toHaveTextContent(
      /BusinessHarbour GoodsApplicantJordan Lee/
    )
  })

  it('names the ACUSD first when they go in, and says why one failed', () => {
    renderDetail({
      ...stuck,
      direction: 'burn',
      state: 'failed',
      stuck: null,
      reasonCode: 'CHAIN_FAILED',
    })
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      /^Conversion of 250\.00 ACUSD to dollars, Jordan Lee$/
    )
    expect(
      screen.getByText(/^It did not complete on chain\./)
    ).toHaveTextContent(/ CHAIN_FAILED$/)
    expect(screen.queryByRole('region', { name: 'What to do' })).toBeNull()
  })

  it('closes the button with the time the issuer is still asked', () => {
    renderDetail(pollingAgain)
    expect(askButton()).toBeDisabled()
    expect(askButton()).toHaveAccessibleDescription(
      /The issuer is still asked about this conversion\. That stops in 1 day\.$/
    )
  })

  it('asks for a note and no code, and shows the conversion the server sent back', async () => {
    fetchMock.mockResolvedValueOnce(json(pollingAgain))
    renderDetail(stuck)

    await askWith('An outage at the issuer is over')

    expect(
      await screen.findByText(
        'The issuer is asked about it again on the next run of background work.'
      )
    ).toBeVisible()
    const [post] = fetchMock.mock.calls[0] as [Request]
    expect(await post.clone().json()).toEqual({
      expectedVersion: 1452,
      note: 'ISSUER_OUTAGE_OVER',
    })
    await waitFor(() => expect(askButton()).toBeDisabled())
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'What to do' })).toHaveFocus()
    )
  })

  it('puts what to do first, then what matters for it, and the past at the end', () => {
    renderDetail(stuck)
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual([
      'What to do',
      'Conversion',
      'Customer',
      'Issuer',
      'Timeline',
      'Postings',
      'Outbox events',
      'Audit trail',
    ])
  })

  it('asks the person to look again when their copy was old and it is still stuck', async () => {
    fetchMock
      .mockResolvedValueOnce(
        json(
          {
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            code: 'STALE_RECORD',
            detail: 'This changed since you loaded it.',
          },
          409
        )
      )
      .mockResolvedValueOnce(json({ ...stuck, version: 1460 }))
    renderDetail(stuck)

    await askWith('What stopped the checks is fixed')

    expect(
      await screen.findByText(
        'This changed while you were looking at it. The latest version is shown now. Check it, then decide again.'
      )
    ).toBeVisible()
    expect(askButton()).toBeEnabled()
  })
})
