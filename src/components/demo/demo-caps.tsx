'use client'

import { createContext, useContext, type ReactNode } from 'react'

/**
 * Whether the money forms show the demo's caps in their hints, in place
 * of the product's limits (src/domain/demo/limits.ts). The customer
 * area's layout turns it on in demo mode, where the server refuses
 * anything past a cap. Off everywhere else.
 */
const DemoCapsContext = createContext(false)

export function DemoCapsProvider({
  on,
  children,
}: {
  on: boolean
  children: ReactNode
}) {
  return <DemoCapsContext value={on}>{children}</DemoCapsContext>
}

/** True where the forms should name the demo's caps. */
export function useDemoCaps(): boolean {
  return useContext(DemoCapsContext)
}
