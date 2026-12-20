// @vitest-environment node
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))

vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))
// The fonts are loaded by the Next.js compiler, which tests do not run
vi.mock('next/font/google', () => ({
  Geist: () => ({ variable: 'font-sans' }),
  Geist_Mono: () => ({ variable: 'font-mono' }),
}))

import RootLayout from './layout'

beforeEach(() => {
  demo.on = false
})

/** The body the root layout renders around a page. */
function body() {
  const html = renderToStaticMarkup(
    <RootLayout>
      <main>The page</main>
    </RootLayout>
  )
  return html.slice(html.indexOf('<body'))
}

describe('the root layout', () => {
  // With no router there is no path, as on any page but the landing
  // page, which leaves the banner out (DemoBanner.test.tsx)
  it('puts the demo banner first on the pages of the demo', () => {
    demo.on = true
    expect(body()).toMatch(
      /^<body[^>]*><aside aria-label="Demo"[^>]*><p>Simulated money and market data\. Resets nightly\.<\/p><\/aside><main>The page<\/main><\/body>/
    )
  })

  it('renders the page alone outside demo mode', () => {
    expect(body()).toMatch(/^<body[^>]*><main>The page<\/main><\/body>/)
  })
})
