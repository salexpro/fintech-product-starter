// Checks the output of `next build`. Run it after a build: pnpm check:build
//
// Four things that a build can get wrong while every page still works
// in a browser, so only a look at the files catches them:
//
// 1. The landing page is prerendered, and its HTML has to hold the page
//    itself. A Suspense boundary above it (a loading file at the root,
//    for example) makes Next.js write the fallback into the HTML and
//    keep the content in a hidden block that a script swaps in. A reader
//    without JavaScript, a link preview or a crawler then sees a spinner.
//
// 2. Nothing secret reaches a browser. The demo personas' password,
//    their authenticator secrets and their email addresses are public in
//    the repo on purpose, and still must never be in a file the browser
//    loads or in a prerendered page. That holds with demo mode on and
//    off: build both ways and run this after each. The values come from
//    scripts/check-build-secrets.ts, and are never printed.
//
// 3. No source map and no development tool is in what the browser
//    loads.
//
// 4. The demo's tour is in the demo's build and in no other. Its files end
//    in .demo.tsx, which next.config.ts leaves out while DEMO_MODE is off.
//    Run this with the DEMO_MODE the build had.
//
// Server code is not checked for the secrets: the demo's sign-in runs
// there, and holds them on purpose.
//
//   node scripts/check-build.mjs [--dir <build folder>]
//
// --dir checks another folder than .next, and --secrets takes the
// values from another helper. The tests use them.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dirFlag = process.argv.indexOf('--dir')
const buildDir = resolve(dirFlag === -1 ? '.next' : process.argv[dirFlag + 1])

/** Every file under a folder, or none when it does not exist. */
function filesUnder(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? filesUnder(path) : [path]
  })
}

const shown = (file) => relative(buildDir, file).split(sep).join('/')

const problems = []
const hints = new Set()

// 1. Prerendered pages hold their content

const PRERENDERED = [
  { file: 'server/app/index.html', route: '/', mustHold: '<h1' },
]

for (const { file, route, mustHold } of PRERENDERED) {
  const path = join(buildDir, file)
  if (!existsSync(path)) {
    problems.push(`${route}: ${file} is missing. Is the page still static?`)
    continue
  }
  const html = readFileSync(path, 'utf8')
  const body = html.slice(html.indexOf('<body'))
  const before = problems.length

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
  if (problems.length > before) {
    hints.add(
      'A loading.tsx or a Suspense boundary above a static page is the usual cause.'
    )
  }
}

// 2. Nothing secret in what browsers get

/** What the browser loads: scripts, styles, fonts and images. */
const clientFiles = filesUnder(join(buildDir, 'static'))

/** Pages and files written at build time, served as they are. */
const prerenderedFiles = [
  ...filesUnder(join(buildDir, 'server', 'app')),
  ...filesUnder(join(buildDir, 'server', 'pages')),
].filter((file) => /\.(html|rsc|body|meta)$/.test(file))

if (!clientFiles.some((file) => file.endsWith('.js'))) {
  problems.push(
    `There are no scripts in ${shown(join(buildDir, 'static'))}. Is ${buildDir} a build?`
  )
}

/**
 * The values to look for, from scripts/check-build-secrets.ts. Anything
 * that goes wrong while reading them stops the check with a fixed
 * message: an error, or the helper's output, could hold a value.
 *
 * @returns {{ label: string, value: string }[]}
 */
function readSecrets() {
  const secretsFlag = process.argv.indexOf('--secrets')
  const helper =
    secretsFlag === -1
      ? join(root, 'scripts', 'check-build-secrets.ts')
      : resolve(process.argv[secretsFlag + 1])
  try {
    const output = execFileSync(
      process.execPath,
      ['--conditions=react-server', '--import', 'tsx', helper],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const list = JSON.parse(output)
    const fine =
      Array.isArray(list) &&
      list.length > 0 &&
      list.every(
        (entry) =>
          typeof entry?.label === 'string' &&
          typeof entry?.value === 'string' &&
          entry.value.length > 0
      )
    if (fine) return list
  } catch {
    // Said below, without the error: it may hold a value
  }
  console.error(
    'check-build: the list of secrets to look for could not be read. Run node --conditions=react-server --import tsx scripts/check-build-secrets.ts > /dev/null to see why.'
  )
  process.exit(1)
}

const secrets = readSecrets()

for (const file of [...clientFiles, ...prerenderedFiles]) {
  // Every value is ASCII, so reading the bytes as Latin-1 finds it in
  // any file, a font or an image included
  const text = readFileSync(file).toString('latin1')
  for (const { label, value } of secrets) {
    if (text.includes(value)) {
      problems.push(`${shown(file)} holds ${label}`)
      hints.add(
        'A client component, or a static page, imports the server credentials or the personas. Keep them in server code.'
      )
    }
  }
}

// 3. No source map and no development tool in what browsers get

/** Strings that only a development build or a development tool contains. */
const DEV_ONLY = [
  // React Fast Refresh registers every component it can reload
  { marker: '$RefreshReg$', what: 'React Fast Refresh' },
  { marker: 'react-refresh', what: 'React Fast Refresh' },
  // The development overlay of Next.js
  { marker: 'next-devtools', what: 'the Next.js development overlay' },
  // The client that reloads modules while next dev runs
  { marker: 'turbopack-hot', what: 'hot module reloading' },
  { marker: 'webpack-hot', what: 'hot module reloading' },
  { marker: 'ReactQueryDevtools', what: 'the React Query devtools' },
]

for (const file of clientFiles) {
  if (file.endsWith('.map')) {
    problems.push(`${shown(file)} is a source map`)
    hints.add(
      'Turn productionBrowserSourceMaps off in next.config.ts: a source map gives the whole source away.'
    )
    continue
  }
  if (!/\.(js|css)$/.test(file)) continue
  const text = readFileSync(file, 'utf8')
  if (/[#@] sourceMappingURL=/.test(text)) {
    problems.push(`${shown(file)} points to a source map`)
  }
  for (const { marker, what } of DEV_ONLY) {
    if (text.includes(marker)) {
      problems.push(`${shown(file)} holds ${what} (${marker})`)
      hints.add(
        'Build with NODE_ENV=production, and import development tools only in development.'
      )
    }
  }
}

// 4. The tour in the demo's build alone

/** What only the tour's own code and styles hold, in any build. */
const TOUR_MARKERS = ['demo_tour', 'data-tour-bar']
const isDemoBuild = process.env.DEMO_MODE === 'on'

const withTour = clientFiles.filter((file) => {
  if (!/\.(js|css)$/.test(file)) return false
  const text = readFileSync(file, 'utf8')
  return TOUR_MARKERS.some((marker) => text.includes(marker))
})

if (isDemoBuild && withTour.length === 0) {
  // Without this the check below could look for a name nothing has any more
  problems.push("The demo's tour is in no script of this demo build")
  hints.add(
    'Was it built with DEMO_MODE=on? If the tour was renamed, change TOUR_MARKERS here.'
  )
}
if (!isDemoBuild) {
  for (const file of withTour) {
    problems.push(`${shown(file)} holds the demo's tour`)
    hints.add(
      'Only files that end in .demo.tsx may import src/components/demo/tour. For a build made with DEMO_MODE=on, run this with it too.'
    )
  }
}

if (problems.length > 0) {
  console.error('check-build: the build output is not right\n')
  for (const problem of problems) console.error(`  ${problem}`)
  if (hints.size > 0) console.error('')
  for (const hint of hints) console.error(hint)
  process.exit(1)
}

console.log(
  `check-build: ${PRERENDERED.length} prerendered page(s) hold their content, ` +
    `and ${clientFiles.length + prerenderedFiles.length} files hold no secret, ` +
    `source map or development tool${isDemoBuild ? '' : ", and nothing of the demo's tour"}`
)
