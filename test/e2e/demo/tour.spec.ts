import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
} from '@playwright/test'

import { TOUR_TITLE } from '~components/demo/tour/steps'
import {
  namesIn,
  TOUR_END_WAYS,
  TOUR_WAYS,
  TOUR_WORDS,
} from '~components/demo/tour/words'
import type { TourSay } from '~domain/demo/tour'

import { expectNoViolations } from '../support/axe'
import { BACKGROUND, statusOf } from '../support/flows'
import {
  closeVisitors,
  confirmRelease,
  enterCode,
  pickWhy,
  sayWhy,
  spendTheAcusd,
  visitor,
  whyReleased,
} from './visitor'

/**
 * The tour as a visitor takes it who has three minutes and reads only the
 * bar at the top: from the landing page to the end, pressing what is in
 * bold, by the name the bar gives it. A screen that renames a button, or
 * moves it out of sight, fails here. The words are in
 * src/components/demo/tour/words.ts.
 */

test.afterEach(closeVisitors)

/** A phone as a browser leaves it: less its own bars. */
const PHONE = { width: 390, height: 664 }
const DESKTOP = { width: 1280, height: 800 }

class Tour {
  readonly bar: Locator
  readonly main: Locator

  constructor(readonly page: Page) {
    this.bar = page.getByRole('complementary', { name: 'Tour of the demo' })
    this.main = page.getByRole('main')
  }

  static async from(browser: Browser, viewport = DESKTOP) {
    const context = await visitor(browser, { viewport })
    return new Tour(await context.newPage())
  }

  /** From the landing page, by its own button and the one of the tour. */
  async start() {
    await this.page.route('**/_vercel/**', (route) => route.abort())
    await this.page.goto('/')
    await this.page.getByRole('link', { name: 'Try the demo' }).first().click()
    await this.page.getByRole('button', { name: 'Start the tour' }).click()
    await expect(this.page).toHaveURL(/\/app\/withdraw$/)
    await expect(this.main.getByRole('heading', { level: 1 })).toBeVisible()
  }

  /** Waits until the bar says this, in full. */
  async says(say: TourSay) {
    const words = TOUR_WORDS[say].replaceAll('**', '')
    await expect(this.bar).toContainText(words, BACKGROUND)
  }

  /**
   * What a name in the bar stands for on the page. A button that moves
   * money goes on with how much: "Send" is "Send 25.00 ACUSD" there.
   */
  named(name: string) {
    const startsWithIt = { name: new RegExp(`^${name}( |$)`) }
    return this.main
      .getByRole('radio', startsWithIt)
      .or(this.main.getByRole('button', startsWithIt))
      .first()
  }

  /** On screen as it is, under no bar and above the lower edge. */
  async expectInSight(what: Locator) {
    await expect(async () => {
      const box = (await what.boundingBox())!
      const bar = (await this.bar.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(bar.y + bar.height)
      expect(box.y + box.height).toBeLessThanOrEqual(
        this.page.viewportSize()!.height
      )
    }).toPass({ timeout: 5_000 })
  }

  /** Does what the bar says, name by name. */
  async follow(say: TourSay) {
    await this.says(say)
    const names = namesIn(TOUR_WORDS[say])
    // The first thing to press needs no scrolling
    await this.expectInSight(this.named(names[0]))
    for (const name of names) {
      if (/^[\d.]+$/.test(name)) {
        await this.main.getByRole('textbox', { name: 'Amount' }).fill(name)
        continue
      }
      if ((await this.named(name).count()) > 0) {
        await this.named(name).click()
        continue
      }
      // Neither a button nor a choice on the page: one of a list, which is
      // in the window that the last button opened, or on the page
      const to = this.main.getByRole('combobox', { name: 'To', exact: true })
      const why = whyReleased(this.page)
      await expect(to.or(why)).toBeVisible()
      if (await why.isVisible()) {
        await pickWhy(this.page, name)
        continue
      }
      await to.click()
      await this.page
        .getByRole('option', { name: new RegExp(`^${name}`) })
        .click()
      // While the list is there, nothing else on the page is
      await expect(this.page.getByRole('listbox')).toBeHidden()
    }
  }

  /** The one way on, in the bar. */
  way(way: keyof typeof TOUR_WAYS) {
    const name = TOUR_WAYS[way]
    return this.bar
      .getByRole('button', { name })
      .or(this.bar.getByRole('link', { name }))
  }
}

for (const [device, viewport] of [
  ['a desktop', DESKTOP],
  ['a phone', PHONE],
] as const) {
  test(`leads from the landing page to the end by what the bar says, on ${device}`, async ({
    browser,
  }) => {
    const tour = await Tour.from(browser, viewport)
    const { page, bar } = tour
    await tour.start()
    await expect(bar).toContainText('Step 1 of 4')
    await expect(bar).toContainText('You are Jordan, a customer')
    // The bar takes the place of the line, so there is one way on
    await expect(page.getByRole('link', { name: 'Switch person' })).toBeHidden()
    await expectNoViolations(page, 'the first step of the tour')

    await tour.follow('send.form')
    await enterCode(page)
    await tour.says('send.done')
    await expect(bar).toContainText('Step 1 of 4 done')
    await expect(statusOf(page)).toHaveText('In review', BACKGROUND)
    const id = new URL(page.url()).pathname.split('/').at(-1)

    // As Riley, at the hold of this payment and of no other
    await tour.way('decide').click()
    await expect(page).toHaveURL(/\/ops\/holds\/[\w-]+$/)
    await expect(bar).toContainText('You are Riley, staff')
    await expect(
      tour.main.locator(`a[href="/ops/transfers/${id}"]`)
    ).toHaveCount(1)
    await tour.follow('decide.release')
    await confirmRelease(page)
    await enterCode(page)
    await tour.says('decide.released')

    await tour.way('tell').click()
    await expect(page).toHaveURL(new RegExp(`/ops/travel-rule/${id}$`))
    await expect(page.getByText('Harbor Demo Exchange').first()).toBeVisible()
    await tour.says('tell.done')
    await expect(statusOf(page)).toHaveText('Satisfied', BACKGROUND)

    await tour.way('book').click()
    await expect(page).toHaveURL(new RegExp(`/ops/transfers/${id}$`))
    await tour.expectInSight(
      page.getByRole('heading', { name: 'Withdrawal locked' })
    )
    await tour.says('end.left')
    await expect(
      page.getByRole('heading', { name: 'Withdrawal settled' })
    ).toBeVisible(BACKGROUND)
    // The bar has grown by its two ways on, and covers nothing of it
    await tour.expectInSight(page.getByRole('heading', { name: 'Postings' }))
    await expectNoViolations(page, 'the end of the tour')

    await bar.getByRole('link', { name: TOUR_END_WAYS.console }).click()
    await expect(page).toHaveURL(/\/ops$/)
    await expect(bar).toBeHidden()
    await expect(
      page.getByRole('link', { name: 'Switch person' })
    ).toBeVisible()
  })
}

test('fits a small phone, where nothing scrolls sideways', async ({
  browser,
}) => {
  const tour = await Tour.from(browser, { width: 320, height: 568 })
  await tour.start()
  await tour.says('send.form')
  await expectNoViolations(tour.page, 'the tour on a small phone')
  expect(
    await tour.page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    )
  ).toBeLessThanOrEqual(0)
})

test('stays through a reload, the way back and a detour, and in a second tab', async ({
  browser,
}) => {
  const tour = await Tour.from(browser)
  const { page, bar } = tour
  await tour.start()
  await tour.follow('send.form')
  await enterCode(page)
  await tour.says('send.done')
  const jordans = page.url()
  await page.reload()
  await tour.says('send.done')
  await tour.way('decide').click()
  await tour.says('decide.release')
  const hold = page.url()

  // A tab that still shows Jordan's page says so, and catches up
  const other = new Tour(await page.context().newPage())
  await other.page.goto(jordans)
  await expect(other.way('open_payment')).toBeVisible()
  await other.way('open_payment').click()
  await expect(other.page).toHaveURL(hold)

  // Released there, and this tab hears of it when the visitor is back
  await other.follow('decide.release')
  await confirmRelease(other.page)
  await enterCode(other.page)
  await other.says('decide.released')
  await page.bringToFront()
  await page.goto('/ops/alerts')
  await expect(tour.way('tell')).toBeVisible()
  await page.goBack()
  await tour.says('decide.released')

  // Left in one tab, it is over in both
  await bar.getByRole('button', { name: 'Leave the tour' }).click()
  await expect(bar).toBeHidden()
  await other.page.reload()
  await expect(other.bar).toBeHidden()
  await page.goto('/demo')
  await expect(
    page
      .getByRole('region', { name: TOUR_TITLE })
      .getByRole('button', { name: 'Start the tour' })
  ).toBeVisible()
})

test('stays left on the page the visitor goes back to', async ({ browser }) => {
  const tour = await Tour.from(browser)
  const { page, bar } = tour
  await tour.start()
  await bar.getByRole('button', { name: 'Leave the tour' }).click()
  const banner = page.getByRole('link', { name: 'Switch person' })
  await banner.click()
  await expect(page).toHaveURL(/\/demo$/)

  // The router shows the page before as it was, when the tour was on
  await page.goBack()
  await expect(page).toHaveURL(/\/app\/withdraw$/)
  // The banner has its link while there is no bar
  await expect(banner).toBeVisible()
  await expect(bar).toBeHidden()
})

test('takes two people from 100.00 on, and never leaves the visitor without a way on', async ({
  browser,
}) => {
  const tour = await Tour.from(browser)
  const { page } = tour
  await tour.start()
  // Not what the bar says, but what a curious visitor may do
  await tour.main.getByRole('radio', { name: /^To an address/ }).check()
  await tour.main.getByRole('textbox', { name: 'Amount' }).fill('100.00')
  await tour.main.getByRole('combobox', { name: 'To', exact: true }).click()
  await page.getByRole('option', { name: /^Watched wallet/ }).click()
  await tour.main
    .getByRole('button', { name: 'Send 100.00 ACUSD', exact: true })
    .click()
  await enterCode(page)
  await tour.way('decide').click()
  await tour.follow('decide.ask')
  await sayWhy(page)
  await enterCode(page)
  await tour.says('decide.asked')
  await tour.way('agree').click()
  await tour.follow('decide.agree')
  await page
    .getByRole('dialog', { name: 'Approve this request?' })
    .getByRole('button', { name: 'Approve' })
    .click()
  await enterCode(page)
  await tour.says('decide.released')
  await expect(tour.way('tell')).toBeVisible()
})

test('goes on when another visitor has spent what Jordan had', async ({
  browser,
}) => {
  const tour = await Tour.from(browser)
  const { page } = tour
  await tour.start()
  await tour.says('send.form')
  await spendTheAcusd(browser)

  // This page still shows what there was. The payment is refused, and the bar
  // says what to do about it
  await tour.follow('send.form')
  await enterCode(page)
  await tour.says('send.short')
  await tour.way('as_jordan').click()
  await tour.follow('send.form')
  await enterCode(page)
  await tour.says('send.done')

  // Somebody who opens the form later is told at once
  const next = await Tour.from(browser)
  await next.start()
  await spendTheAcusd(browser)
  await next.page.reload()
  await next.says('send.short')
})
