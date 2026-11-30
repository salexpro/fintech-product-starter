// Checks the output of `next build`. Run it after a build: pnpm check:build
//
// The landing page is prerendered, and its HTML has to hold the page
// itself. A Suspense boundary above it (a loading file at the root, for
// example) makes Next.js write the fallback into the HTML and keep the
// content in a hidden block that a script swaps in. A reader without
// JavaScript, a link preview or a crawler then sees a spinner. The page
// still "works" in a browser, so only a look at the HTML catches it.
import { existsSync, readFileSync } from 'node:fs'

const PRERENDERED = [
  { file: '.next/server/app/index.html', route: '/', mustHold: '<h1' },
]

const problems = []

for (const { file, route, mustHold } of PRERENDERED) {
  if (!existsSync(file)) {
    problems.push(`${route}: ${file} is missing. Is the page still static?`)
    continue
  }
  const html = readFileSync(file, 'utf8')
  const body = html.slice(html.indexOf('<body'))

  if (!body.includes(mustHold)) {
    problems.push(`${route}: the HTML does not hold ${mustHold}`)
  }
  // A boundary that was still waiting when the shell was written
  if (body.includes('<!--$?-->')) {
    problems.push(`${route}: the HTML has a pending Suspense boundary`)
  }
  // Content that only shows once a script moves it into place
  if (/<div hidden[^>]*id="S:\d+"/.test(body)) {
    problems.push(`${route}: part of the page is hidden until a script runs`)
  }
}

if (problems.length > 0) {
  console.error('check-build: the build output is not right\n')
  for (const problem of problems) console.error(`  ${problem}`)
  console.error(
    '\nA loading.tsx or a Suspense boundary above a static page is the usual cause.'
  )
  process.exit(1)
}

console.log(
  `check-build: ${PRERENDERED.length} prerendered page(s) hold their content`
)
