import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import { DemoSwitchesNote } from './DemoSwitchesNote'

beforeEach(() => {
  demo.on = false
})

describe('DemoSwitchesNote', () => {
  it('says in one line that the demo turns the switches back off', () => {
    demo.on = true
    render(<DemoSwitchesNote />)
    expect(
      screen.getByText(
        'In the demo, a switch turns itself back off after 10 minutes, and one switch can be turned on each hour, so a visitor cannot stop the work for everyone.'
      )
    ).toBeVisible()
  })

  it('renders nothing with demo mode off', () => {
    const { container } = render(<DemoSwitchesNote />)
    expect(container).toBeEmptyDOMElement()
  })
})
