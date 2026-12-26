// Takes the pictures of the product for the landing page, from a demo
// that is running:
//
//   pnpm demo:screens http://localhost:3000
//
// It enters as a customer and as staff, on a wide screen and on a phone,
// in the light and the dark theme, and writes public/screens. The landing
// page shows them (src/components/marketing/Screens.tsx), so take them
// again when the first screen of either side changes, then look at them:
// the leak scan asks for a new picture to be approved.
//
// Use a demo that has just been reset. What visitors did shows up in it.
import { chromium, type Browser } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import {
  SCREEN_SIZES,
  screenPath,
  type ScreenSize,
  type ScreenTheme,
  type SideName,
} from '~components/marketing/screen-files'

const [address = 'http://localhost:3000'] = process.argv.slice(2)

const FIRST_SCREENS: readonly {
  side: SideName
  /** The demo person it is seen as. */
  person: string
  path: string
}[] = [
  { side: 'customer', person: 'Jordan', path: '/app' },
  { side: 'staff', person: 'Morgan', path: '/ops' },
]

/** How wide the window is for each picture. Its height follows. */
const WINDOW = { wide: 1200, narrow: 390 } as const

const QUALITY = 88

/** Enters as the person, and gives back their session. */
async function enter(browser: Browser, person: string) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto(`${address}/demo`)
    await page
      .getByRole('button', { name: `Continue as ${person}`, exact: true })
      .click()
    await page.waitForURL(/\/(app|ops)/, { timeout: 15_000 })
    return await context.storageState()
  } finally {
    await context.close()
  }
}

async function take(
  browser: Browser,
  session: Awaited<ReturnType<typeof enter>>,
  { side, path }: (typeof FIRST_SCREENS)[number],
  size: ScreenSize,
  theme: ScreenTheme
) {
  const { width, height } = SCREEN_SIZES[size]
  const scale = width / WINDOW[size]
  const context = await browser.newContext({
    storageState: session,
    viewport: { width: WINDOW[size], height: Math.round(height / scale) },
    deviceScaleFactor: scale,
    colorScheme: theme,
    reducedMotion: 'reduce',
  })
  try {
    const page = await context.newPage()
    await page.goto(address + path, { waitUntil: 'networkidle' })
    // The demo's own bar is not a part of the product, nor are Next's tools
    await page.addStyleTag({
      content: '[data-demo-banner], nextjs-portal { display: none !important }',
    })
    const devtools = await context.newCDPSession(page)
    const { data } = await devtools.send('Page.captureScreenshot', {
      format: 'webp',
      quality: QUALITY,
    })
    const file = join('public', screenPath(side, size, theme))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, Buffer.from(data, 'base64'))
    console.log(file)
  } finally {
    await context.close()
  }
}

async function main() {
  const browser = await chromium.launch()
  try {
    await Promise.all(
      FIRST_SCREENS.map(async (screen) => {
        // Once for all four: the demo limits how often a person is entered
        const session = await enter(browser, screen.person)
        for (const size of ['wide', 'narrow'] as const) {
          for (const theme of ['light', 'dark'] as const) {
            await take(browser, session, screen, size, theme)
          }
        }
      })
    )
  } finally {
    await browser.close()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
