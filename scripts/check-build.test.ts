import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import { PERSONA_PASSWORD, personaTotpSecret } from '~server/demo/credentials'

import { base32, demoSecrets, secretRecipePrefix } from './check-build-secrets'

// The build check, run on a made-up build folder: a clean one passes,
// and each thing it looks for, planted once, fails it.

const root = fileURLToPath(new URL('..', import.meta.url))
const script = join(root, 'scripts', 'check-build.mjs')

let dir: string

const LANDING =
  '<!DOCTYPE html><html><head></head><body><main><h1>Acme</h1></main></body></html>'

function put(path: string, content: string) {
  const file = join(dir, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

function check(extra: string[] = [], demoMode: 'on' | 'off' = 'off') {
  const result = spawnSync(process.execPath, [script, '--dir', dir, ...extra], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, DEMO_MODE: demoMode },
  })
  return {
    passed: result.status === 0,
    output: `${result.stdout}${result.stderr}`,
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'check-build-'))
  put('server/app/index.html', LANDING)
  put('server/app/index.rsc', '1:"$Sreact.fragment"')
  put('static/chunks/main.js', 'console.log("the app")')
  put('static/chunks/app.css', 'body{color:red}')
  put('static/media/font.woff2', 'wOF2 binary')
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const jordan = PERSONAS[0]

describe('check-build', () => {
  it('passes a clean build', () => {
    const { passed, output } = check()
    expect(output).toMatch(/hold no secret, source map or development tool/)
    expect(passed).toBe(true)
  })

  it('lets server code hold the secrets: the demo sign-in runs there', () => {
    put('server/app/api/demo/sign-in/route.js', `"${PERSONA_PASSWORD}"`)
    expect(check().passed).toBe(true)
  })

  it.each([
    [
      'the password, in a client chunk',
      'static/chunks/demo.js',
      () => PERSONA_PASSWORD,
    ],
    [
      'an authenticator secret, in a client chunk',
      'static/chunks/panel.js',
      () => personaTotpSecret(jordan),
    ],
    [
      'an authenticator secret in base32, in a prerendered payload',
      'server/app/index.segments/_full.segment.rsc',
      () => base32(personaTotpSecret(jordan)),
    ],
    [
      'an email address, in a prerendered page',
      'server/app/demo.html',
      () => jordan.email,
    ],
    [
      'the password, in a prerendered route',
      'server/app/robots.txt.body',
      () => PERSONA_PASSWORD,
    ],
    [
      'the password, in a page of the pages router',
      'server/pages/404.html',
      () => PERSONA_PASSWORD,
    ],
  ])('fails on %s, and never prints it', (_name, path, value) => {
    put(path, `const planted = "${value()}"`)
    const { passed, output } = check()
    expect(passed).toBe(false)
    expect(output).toContain(path)
    expect(output).not.toContain(value())
  })

  it('names what it found without its value', () => {
    put('static/chunks/demo.js', `"${PERSONA_PASSWORD}"`)
    expect(check().output).toContain(
      'static/chunks/demo.js holds the password of the demo personas'
    )
  })

  it('fails on a source map, and on a script that points to one', () => {
    put('static/chunks/main.js.map', '{"version":3}')
    let result = check()
    expect(result.passed).toBe(false)
    expect(result.output).toContain('static/chunks/main.js.map is a source map')

    rmSync(join(dir, 'static/chunks/main.js.map'))
    put('static/chunks/main.js', 'x()\n//# sourceMappingURL=main.js.map')
    result = check()
    expect(result.passed).toBe(false)
    expect(result.output).toContain('points to a source map')
  })

  it.each(['$RefreshReg$', 'next-devtools/userspace/app', 'turbopack-hot'])(
    'fails on a development tool: %s',
    (marker) => {
      put('static/chunks/dev.js', `window["${marker}"]=1`)
      const { passed, output } = check()
      expect(passed).toBe(false)
      expect(output).toContain('static/chunks/dev.js holds')
    }
  )

  describe("the demo's tour", () => {
    const script = 'document.cookie = "acme.demo_tour=1.send"'

    it.each([
      ['a script', 'static/chunks/tour.js', script],
      ['a style', 'static/chunks/tour.css', 'body:has([data-tour-bar]){}'],
    ])('fails a product build that has %s of it', (_, path, content) => {
      put(path, content)
      const { passed, output } = check()
      expect(passed).toBe(false)
      expect(output).toContain(`${path} holds the demo's tour`)
    })

    it("belongs in the demo's build, which fails without it", () => {
      const without = check([], 'on')
      expect(without.passed).toBe(false)
      expect(without.output).toContain(
        "The demo's tour is in no script of this demo build"
      )
      put('static/chunks/tour.js', script)
      expect(check([], 'on').passed).toBe(true)
    })
  })

  it('still fails a landing page without its content, or waiting on Suspense', () => {
    put(
      'server/app/index.html',
      '<html><body><!--$?--><p>Loading</p></body></html>'
    )
    const { passed, output } = check()
    expect(passed).toBe(false)
    expect(output).toContain('the HTML does not hold <h1')
    expect(output).toContain('pending Suspense boundary')
  })

  it('fails on the start every authenticator secret shares, with no persona after it', () => {
    const prefix = secretRecipePrefix()
    put('static/chunks/recipe.js', `const make = (key) => "${prefix}" + key`)
    const { passed, output } = check()
    expect(passed).toBe(false)
    expect(output).toContain(
      'static/chunks/recipe.js holds the start every authenticator secret shares'
    )
    expect(output).not.toContain(prefix)
  })

  it('prints a fixed message, and no value, when the list of secrets cannot be read', () => {
    const helpers = mkdtempSync(join(tmpdir(), 'check-build-helper-'))
    try {
      const garbage = join(helpers, 'garbage.mjs')
      writeFileSync(
        garbage,
        `process.stdout.write('not json ' + ${JSON.stringify(PERSONA_PASSWORD)})`
      )
      const failing = join(helpers, 'failing.mjs')
      writeFileSync(
        failing,
        `console.error(${JSON.stringify(PERSONA_PASSWORD)}); process.exit(3)`
      )
      const wrongShape = join(helpers, 'shape.mjs')
      writeFileSync(
        wrongShape,
        `process.stdout.write(JSON.stringify([{ label: 1, value: ${JSON.stringify(PERSONA_PASSWORD)} }]))`
      )
      for (const helper of [garbage, failing, wrongShape]) {
        const { passed, output } = check(['--secrets', helper])
        expect(passed, helper).toBe(false)
        expect(output).toContain(
          'check-build: the list of secrets to look for could not be read'
        )
        expect(output).not.toContain(PERSONA_PASSWORD)
      }
    } finally {
      rmSync(helpers, { recursive: true, force: true })
    }
  })

  it('fails a folder that is not a build', () => {
    rmSync(join(dir, 'static'), { recursive: true })
    const { passed, output } = check()
    expect(passed).toBe(false)
    expect(output).toContain('There are no scripts in static')
  })
})

describe('the secrets it looks for', () => {
  it('are the password, the recipe of the secrets, and the secret, its base32 form and the address of every persona', () => {
    const secrets = demoSecrets()
    expect(secrets).toHaveLength(3 + PERSONAS.length * 3)
    const prefix = secretRecipePrefix()
    expect(prefix.length).toBeGreaterThanOrEqual(8)
    for (const persona of PERSONAS) {
      expect(personaTotpSecret(persona).startsWith(prefix)).toBe(true)
    }
    const values = secrets.map((secret) => secret.value)
    expect(values).toContain(PERSONA_PASSWORD)
    for (const persona of PERSONAS) {
      expect(values).toContain(personaTotpSecret(persona))
      expect(values).toContain(base32(personaTotpSecret(persona)))
      expect(values).toContain(persona.email)
    }
    // A label never gives the value away
    for (const { label, value } of secrets) expect(label).not.toContain(value)
  })

  it('write base32 as RFC 4648 does, without padding', () => {
    expect(base32('')).toBe('')
    expect(base32('f')).toBe('MY')
    expect(base32('foobar')).toBe('MZXW6YTBOI')
  })
})
