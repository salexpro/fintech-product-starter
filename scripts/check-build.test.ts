import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import { PERSONA_PASSWORD, personaTotpSecret } from '~server/demo/credentials'

import { base32, demoSecrets } from './check-build-secrets'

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

function check() {
  const result = spawnSync(process.execPath, [script, '--dir', dir], {
    cwd: root,
    encoding: 'utf8',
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

  it('fails a folder that is not a build', () => {
    rmSync(join(dir, 'static'), { recursive: true })
    const { passed, output } = check()
    expect(passed).toBe(false)
    expect(output).toContain('There are no scripts in static')
  })
})

describe('the secrets it looks for', () => {
  it('are the password, and the secret, its base32 form and the address of every persona', () => {
    const secrets = demoSecrets()
    expect(secrets).toHaveLength(1 + PERSONAS.length * 3)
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
