import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { OpsData } from './OpsData'

const ask = vi.fn(async () => 'asked again')

function Holds() {
  const { data } = useQuery({
    queryKey: ['holds'],
    queryFn: ask,
    staleTime: 60_000,
  })
  return <p>{data ?? 'Loading'}</p>
}

const show = async (seeds: Parameters<typeof OpsData>[0]['seeds']) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      {await OpsData({ seeds, children: <Holds /> })}
    </QueryClientProvider>
  )

describe('OpsData', () => {
  it('has what the page brought from the first look, and does not ask again', async () => {
    await show([Promise.resolve({ queryKey: ['holds'], data: 'three holds' })])
    expect(screen.getByText('three holds')).toBeVisible()
    expect(ask).not.toHaveBeenCalled()
  })

  it('lets a part ask for itself when the page could not bring its answer', async () => {
    await show([null])
    expect(screen.getByText('Loading')).toBeVisible()
    expect(await screen.findByText('asked again')).toBeVisible()
  })
})
