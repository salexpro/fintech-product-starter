import { appendFileSync } from 'node:fs'
import { relative } from 'node:path'

import type { Reporter, Suite, TestCase } from '@playwright/test/reporter'

/**
 * Names every test that failed and then passed on its retry. Such a
 * test counts as passed, so without this it would go unseen. The list
 * is printed, and added to the summary of the GitHub Actions job when
 * there is one.
 *
 * Retries are off locally and one in CI (playwright.config.ts).
 */
export default class FlakyReporter implements Reporter {
  private readonly _flaky: TestCase[] = []

  onTestEnd(test: TestCase) {
    // Called once per attempt: only the last one says how it ended
    if (test.outcome() === 'flaky' && !this._flaky.includes(test)) {
      this._flaky.push(test)
    }
  }

  onEnd() {
    if (this._flaky.length === 0) return
    const names = this._flaky.map((test) => {
      const titles = [test.title]
      let suite: Suite | undefined = test.parent
      while (suite?.type === 'describe') {
        titles.unshift(suite.title)
        suite = suite.parent
      }
      const file = relative(process.cwd(), test.location.file)
      return `${file}: ${titles.join(' > ')}`
    })
    console.log(
      `\n${names.length} test(s) passed only on a retry:\n${names
        .map((name) => `  ${name}`)
        .join('\n')}`
    )
    const summary = process.env.GITHUB_STEP_SUMMARY
    if (summary) {
      appendFileSync(
        summary,
        [
          '### End-to-end tests that passed only on a retry',
          '',
          ...names.map((name) => `- \`${name}\``),
          '',
        ].join('\n')
      )
    }
  }

  printsToStdio() {
    return false
  }
}
