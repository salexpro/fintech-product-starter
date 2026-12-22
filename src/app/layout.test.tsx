import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))
const route = vi.hoisted(() => ({ pathname: '/' }))

vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }))
// The fonts are loaded by the Next.js compiler, which tests do not run
vi.mock('next/font/google', () => ({
  Geist: () => ({ variable: 'font-sans' }),
  Geist_Mono: () => ({ variable: 'font-mono' }),
}))

import RootLayout from './layout'

beforeEach(() => {
  demo.on = false
  route.pathname = '/'
})

/** The body the root layout renders around a page. */
function body() {
  const html = renderToStaticMarkup(
    <RootLayout>
      <main id="main">
        <a href="/somewhere">The page</a>
      </main>
    </RootLayout>
  )
  return html.slice(html.indexOf('<body'))
}

const SKIP_LINK = '<a href="#main"[^>]*>Skip to the content</a>'
const PAGE = '<main id="main"><a href="/somewhere">The page</a></main>'

/** The names of the page's links, in the order the Tab key reaches them. */
function links(pathname: string) {
  route.pathname = pathname
  const page = new DOMParser().parseFromString(body(), 'text/html')
  return [...page.querySelectorAll('a')].map((link) => link.textContent)
}

describe('the root layout', () => {
  it('puts the demo banner above the pages of the demo', () => {
    demo.on = true
    route.pathname = '/demo'
    expect(body()).toMatch(
      new RegExp(
        `^<body[^>]*>${SKIP_LINK}<aside aria-label="Demo"[^>]*><p>Simulated money and market data\\. Resets nightly\\.</p></aside>${PAGE}</body>`
      )
    )
  })

  it('glides to a part of the same page, and opens a new page at its top at once', () => {
    // Next.js turns the gliding off for a change of page only with this attribute
    expect(renderToStaticMarkup(<RootLayout>x</RootLayout>)).toMatch(
      /^<html[^>]* data-scroll-behavior="smooth"/
    )
    expect(
      readFileSync(join(process.cwd(), 'src/styles/globals.css'), 'utf8')
    ).toMatch(
      /prefers-reduced-motion: no-preference\) \{\s+html \{\s+scroll-behavior: smooth;/
    )
  })

  it('leaves the landing page without the banner, in demo mode too', () => {
    demo.on = true
    expect(body()).toMatch(new RegExp(`^<body[^>]*>${SKIP_LINK}${PAGE}</body>`))
  })

  it('renders the page under the skip link alone outside demo mode', () => {
    expect(body()).toMatch(new RegExp(`^<body[^>]*>${SKIP_LINK}${PAGE}</body>`))
  })

  it.each(['/', '/app', '/ops/holds'])(
    'starts %s with a link past everything to the content',
    (pathname) => {
      expect(links(pathname)).toEqual(['Skip to the content', 'The page'])
    }
  )

  it.each(['/app', '/ops/holds'])(
    "keeps that link ahead of the demo banner's own on %s",
    (pathname) => {
      demo.on = true
      expect(links(pathname)).toEqual([
        'Skip to the content',
        'Switch person',
        'The page',
      ])
    }
  )
})

const src = join(process.cwd(), 'src')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)
      ? [path]
      : []
  })
}

const show = (file: string) => relative(src, file).split(sep).join('/')

describe('the content the skip link leads to', () => {
  it('is the main part of every page, under the one id', () => {
    const mains = sourceFiles(src).flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/<main\b[^>]*>/g)].map(
        ([tag]) => ({ file: show(file), found: /\bid="main"/.test(tag) })
      )
    )
    expect(mains.length).toBeGreaterThan(5)
    expect(mains.filter((main) => !main.found)).toEqual([])
  })

  it('has one skip link, first in the body of the root layout', () => {
    const withLink = sourceFiles(src)
      .filter((file) => readFileSync(file, 'utf8').includes('href="#main"'))
      .map(show)
    expect(withLink).toEqual(['components/app/SkipLink.tsx'])
  })
})
