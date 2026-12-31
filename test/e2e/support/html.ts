import type { Page } from '@playwright/test'

/**
 * The HTML of a page as it was sent, without its scripts. The data of the
 * page is in those too, and nobody sees that. The browser of `page` reads it.
 */
export const htmlWithoutScripts = (page: Page, html: string) =>
  page.evaluate((sent) => {
    const parsed = new DOMParser().parseFromString(sent, 'text/html')
    parsed.querySelectorAll('script').forEach((script) => script.remove())
    return parsed.documentElement.outerHTML
  }, html)
