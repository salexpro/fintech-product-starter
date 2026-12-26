import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The demo banner sits in the flow above every page. A page whose outer
// element is min-h-dvh would then be the banner's height taller than
// the screen. Such pages use min-h-frame instead, which globals.css
// shortens by whatever the banner takes. These tests keep it that way.

const src = fileURLToPath(new URL('../..', import.meta.url))

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : []
  })
}

const show = (file: string) => relative(src, file).split(sep).join('/')

describe('pages that fill the screen', () => {
  it('use min-h-frame, and only the body is min-h-dvh', () => {
    const fullHeight = sourceFiles(src)
      .filter((file) =>
        /className="[^"]*\bmin-h-(dvh|screen|svh|lvh)\b/.test(
          readFileSync(file, 'utf8')
        )
      )
      .map(show)
    expect(fullHeight).toEqual(['app/layout.tsx'])
    expect(readFileSync(join(src, 'app', 'layout.tsx'), 'utf8')).toContain(
      '<body className="min-h-dvh">'
    )
  })

  it('include the sign-in and demo layouts, the shell and the full-page notices', () => {
    const framed = sourceFiles(src)
      .filter((file) =>
        /className="[^"]*\bmin-h-frame\b/.test(readFileSync(file, 'utf8'))
      )
      .map(show)
      .sort()
    expect(framed).toEqual([
      'app/(auth)/layout.tsx',
      'app/(demo)/layout.demo.tsx',
      'app/error.tsx',
      'app/not-found.tsx',
      'components/app/AreaNotice.tsx',
      'components/app/Shell.tsx',
    ])
  })

  it('give the height back to the banner only when the banner is there', () => {
    const css = readFileSync(join(src, 'styles', 'globals.css'), 'utf8')
    expect(css).toMatch(/@utility min-h-frame \{\s*min-height: 100dvh;/)
    expect(css).toContain('body:has(> [data-demo-banner]) > &')
    expect(css).toContain('body:has(> [data-demo-banner]) {')
    expect(
      readFileSync(join(src, 'components', 'demo', 'DemoBannerBar.tsx'), 'utf8')
    ).toContain('data-demo-banner')
  })
})
