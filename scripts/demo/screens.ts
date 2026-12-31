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
import { chromium, type Browser, type BrowserContext } from '@playwright/test'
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

const QUALITY = 0.88

/** The browser draws the picture again, since it can write webp. */
async function toWebp(context: BrowserContext, png: Buffer) {
  const page = await context.newPage()
  const url = await page.evaluate(
    async ({ source, quality }) => {
      const image = new Image()
      image.src = source
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d')!.drawImage(image, 0, 0)
      return canvas.toDataURL('image/webp', quality)
    },
    {
      source: `data:image/png;base64,${png.toString('base64')}`,
      quality: QUALITY,
    }
  )
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
}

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
    // Playwright's own picture has the scale of the window. The one of the
    // browser's devtools, which can write webp, has one pixel for one
    const webp = await toWebp(context, await page.screenshot())
    const file = join('public', screenPath(side, size, theme))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, webp)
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
