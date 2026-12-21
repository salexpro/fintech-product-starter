import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import { SANDBOX_CHECK_OUTCOMES } from '~domain/onboarding/sandbox'

import { TOUR } from './tour'
import { DemoQueueNote } from './DemoQueueNote'

beforeEach(() => {
  demo.on = false
})

describe('the line above a review queue in the demo', () => {
  it.each(['home', 'holds', 'identity', 'reconciliation'] as const)(
    'is not there outside demo mode, on %s',
    (queue) => {
      const { container } = render(<DemoQueueNote queue={queue} />)
      expect(container).toBeEmptyDOMElement()
    }
  )

  it.each(['home', 'holds', 'identity', 'reconciliation'] as const)(
    'says on %s that the queue is shared, and leads to the demo page',
    (queue) => {
      demo.on = true
      render(<DemoQueueNote queue={queue} />)
      expect(
        screen.getByText(/every visitor works the same queues/)
      ).toBeVisible()
      expect(screen.getByRole('link')).toHaveAttribute('href', '/demo')
    }
  )

  it('says how to make a hold of your own, in the words of the tour', () => {
    demo.on = true
    render(<DemoQueueNote queue="holds" />)
    expect(screen.getByText(/Watched wallet/)).toBeVisible()
    // The step it points to is in the tour
    expect(TOUR.some((step) => step.what.includes('Watched wallet'))).toBe(true)
  })

  it('says how to send an application of your own, by the name of the sandbox choice', () => {
    demo.on = true
    render(<DemoQueueNote queue="identity" />)
    const choice = SANDBOX_CHECK_OUTCOMES.find(
      (outcome) => outcome.label === 'Send to a reviewer'
    )
    expect(choice).toBeDefined()
    expect(screen.getByText(/Send to a reviewer/)).toBeVisible()
  })
})
