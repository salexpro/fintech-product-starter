import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

/** Every rule axe has for WCAG 2.2 at levels A and AA, and its best practices. */
export const AXE_RULES = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
  'wcag22aa',
  'best-practice',
]

/** A small phone, and a desktop. */
export const WIDTHS = [
  { name: 'phone', viewport: { width: 320, height: 640 } },
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
] as const

/** Runs the checks on the page as it is now, a dialog open included. */
export async function expectNoViolations(page: Page, what: string) {
  // A dialog that is still fading in has colours no one reads: wait
  // for every animation that ends to have ended. A spinner's never does.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== 'running' ||
          animation.effect?.getComputedTiming().endTime === Infinity
      )
  )
  const { violations, passes } = await new AxeBuilder({ page })
    .withTags(AXE_RULES)
    .analyze()
  // The rules ran on the page, and not on an empty document
  expect(passes.length).toBeGreaterThan(0)
  // One line per problem and element, so a failure reads on its own
  const found = violations.flatMap((violation) =>
    violation.nodes.map(
      (node) =>
        `${violation.id} (${violation.impact}): ${violation.help} at ${node.target.join(' ')}`
    )
  )
  const width = page.viewportSize()?.width
  expect.soft(found, `axe on ${what} at ${width} px`).toEqual([])
}

/** The checks on what the page shows now, at each width in turn. */
export async function atEachWidth(page: Page, what: string) {
  for (const { viewport } of WIDTHS) {
    await page.setViewportSize(viewport)
    await expectNoViolations(page, what)
  }
}
