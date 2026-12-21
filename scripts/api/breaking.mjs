#!/usr/bin/env node
// Breaking-change check: pnpm api:breaking
//
// Compares openapi/openapi.json, as it is in the working tree, with the
// same file where this branch left the base branch, and fails on a change
// that breaks a client of the API. oasdiff decides what breaks one
// (https://github.com/oasdiff/oasdiff). It runs in Docker, pinned by
// digest, with no network and nothing mounted but what it compares.
//
// A change that breaks clients on purpose is declared: one line in
// openapi/breaking-changes.txt, reviewed in the pull request that makes
// it. A line counts only where it is added. Once it is on the base branch
// it is a record, and does not allow the same change a second time.
//
// oasdiff calls a change an error when it breaks a client for certain,
// and a warning when the document alone cannot tell. Errors fail the
// check. Warnings are printed for the reviewer. LEVELS below changes some
// of its levels: this API may add to a response, and may not take from one
// or stop reading what a client sends (docs/api.md, "Changing a route").
//
// Not seen: the x- fields (x-permission, x-step-up, x-idempotent,
// x-rate-limit). oasdiff reads past them. An operation that starts to ask
// for step-up, or for another permission, passes here. A header that
// becomes required, such as Idempotency-Key, is an ordinary parameter and
// is seen.
//
// Usage:
//   node scripts/api/breaking.mjs [--base <ref>]
//     --base names what to compare with. It defaults to origin/main.
//
// Exit codes: 0 nothing undeclared, 1 a finding, 2 the check could not run.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const SPEC = 'openapi/openapi.json'
const DECLARED = 'openapi/breaking-changes.txt'

// tufin/oasdiff is the image the oasdiff project publishes
const IMAGE =
  'tufin/oasdiff@sha256:7e3e566705f9076de86bd02928d24bedeafd09194aece0ff36a9e29385bbe456' // v1.44.0

/** The level oasdiff gives a change that breaks a client for certain. */
const ERROR = 3

/**
 * Where this API's rules differ from oasdiff's defaults. Its responses are
 * closed objects in the document (additionalProperties: false), so oasdiff
 * takes a new property for an error. A new value of an enum is a warning:
 * the reviewer should see it, and every new problem code is one, in every
 * response that lists the codes.
 *
 * The rest are stricter. A client may read an optional property, and one
 * that still sends a removed filter or field would get an answer to
 * another question than it asked.
 */
const LEVELS = `
response-optional-property-added info
response-required-property-added info
response-property-enum-value-added warn
response-optional-property-removed err
request-parameter-removed err
request-parameter-pattern-changed err
request-property-removed err
`.trimStart()

/** Stands for the reason in the line this prints. It is not one itself. */
const PLACEHOLDER = '<why>'

/**
 * @typedef {object} Finding
 * @property {string} id the rule, such as api-path-removed-without-deprecation
 * @property {string} text what changed, in words
 * @property {number} level 3 for an error, 2 for a warning
 * @property {string} [operation] the method
 * @property {string} [path]
 * @property {string} [section] the part of the document
 * @property {string} fingerprint names this one change
 */

/** @param {Finding} finding */
const whereOf = ({ operation, path, section }) =>
  operation && path ? `${operation} ${path}` : (section ?? 'api')

/**
 * What names a finding in the file of declared changes. The fingerprint
 * makes it this one change, and the rest lets a person read it.
 *
 * @param {Finding} finding
 */
export const keyOf = (finding) =>
  `${finding.fingerprint} ${whereOf(finding)} ${finding.id}`

/**
 * Reads what oasdiff printed. Anything it does not recognise is an error,
 * so a new output format cannot pass for "no changes".
 *
 * @param {string} output
 * @returns {Finding[]}
 */
export function parseFindings(output) {
  const findings = JSON.parse(output)
  if (!Array.isArray(findings)) throw new Error('oasdiff printed no list')
  for (const { id, text, level, fingerprint } of findings) {
    if (!id || !text || !fingerprint || !Number.isInteger(level)) {
      throw new Error('oasdiff printed a change in a form this does not know')
    }
  }
  return findings
}

/**
 * The declared changes: "<key>: <reason>" a line, with empty lines and
 * lines that start with # left out.
 *
 * @param {string} text
 */
export function parseDeclared(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const colon = line.indexOf(': ')
      return colon === -1
        ? { line, key: line.replace(/:$/, ''), reason: '' }
        : { line, key: line.slice(0, colon), reason: line.slice(colon + 2) }
    })
}

/**
 * Sorts the findings by what to do about them.
 *
 * @param {Finding[]} findings
 * @param {string} declaredNow the file in the working tree
 * @param {string} declaredBefore the file at the base
 */
export function judge(findings, declaredNow, declaredBefore) {
  const before = new Set(parseDeclared(declaredBefore).map(({ line }) => line))
  const added = parseDeclared(declaredNow).filter(
    ({ line }) => !before.has(line)
  )
  const errors = findings.filter(({ level }) => level >= ERROR)
  const keys = new Set(findings.map(keyOf))
  const reasons = new Map(
    added
      .filter(({ reason }) => reason && reason !== PLACEHOLDER)
      .map(({ key, reason }) => [key, reason])
  )
  return {
    undeclared: errors.filter((finding) => !reasons.has(keyOf(finding))),
    declared: errors
      .filter((finding) => reasons.has(keyOf(finding)))
      .map((finding) => ({ finding, reason: reasons.get(keyOf(finding)) })),
    warnings: findings.filter(({ level }) => level < ERROR),
    /** Lines this branch adds that name no change it makes */
    unused: added.filter(({ key }) => !keys.has(key)),
  }
}

/**
 * The warnings in short: one entry for each thing said, with the first
 * place it is said of and how many more there are. A new problem code is
 * the same warning in every response of every operation.
 *
 * @param {Finding[]} warnings
 */
export function summarise(warnings) {
  const groups = new Map()
  for (const finding of warnings) {
    const said = finding.text.replace(/ for the response status `\d+`$/, '')
    const group = groups.get(`${finding.id} ${said}`)
    if (group) group.more += 1
    else groups.set(`${finding.id} ${said}`, { finding, said, more: 0 })
  }
  return [...groups.values()]
}

/** Runs a command and returns what it printed, or throws what went wrong. */
function run(command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (result.error) throw new Error(`${command}: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`${command} ${args[0]} failed: ${result.stderr.trim()}`)
  }
  return result.stdout
}

/** A file at a commit, or null when the commit does not have it. */
function fileAt(commit, path) {
  if (!run('git', ['ls-tree', '--name-only', commit, '--', path]).trim()) {
    return null
  }
  return run('git', ['show', `${commit}:${path}`])
}

/** @returns {Finding[]} */
function compare(base, revision) {
  const dir = mkdtempSync(join(tmpdir(), 'api-breaking-'))
  try {
    writeFileSync(join(dir, 'base.json'), base)
    writeFileSync(join(dir, 'revision.json'), revision)
    writeFileSync(join(dir, 'levels.txt'), LEVELS)
    const output = run('docker', [
      'run',
      '--rm',
      '--network=none',
      '--read-only',
      // The folder is open to its owner only
      ...(process.getuid
        ? ['--user', `${process.getuid()}:${process.getgid()}`]
        : []),
      '--volume',
      `${dir}:/specs:ro`,
      IMAGE,
      'breaking',
      '/specs/base.json',
      '/specs/revision.json',
      '--format=json',
      '--severity-levels=/specs/levels.txt',
      '--allow-external-refs=false',
    ])
    return parseFindings(output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const describe = (finding) => `  ${keyOf(finding)}\n    ${finding.text}`

function main() {
  const { values } = parseArgs({
    options: { base: { type: 'string', default: 'origin/main' } },
  })
  // Where the branch left the base, so that what was merged there since
  // does not look like something this branch takes away
  const base = run('git', ['merge-base', values.base, 'HEAD']).trim()
  const against = `${values.base} (${base.slice(0, 7)})`

  const before = fileAt(base, SPEC)
  if (before === null) {
    console.log(`${against} has no ${SPEC}. Nothing to compare.`)
    return 0
  }

  const { undeclared, declared, warnings, unused } = judge(
    compare(before, readFileSync(SPEC, 'utf8')),
    readFileSync(DECLARED, 'utf8'),
    fileAt(base, DECLARED) ?? ''
  )

  if (warnings.length) {
    console.log(
      'May break a client. Look at these, they do not fail the check:'
    )
    for (const { finding, said, more } of summarise(warnings)) {
      const rest = more ? ` (and ${more} more like it)` : ''
      console.log(`  ${whereOf(finding)} ${finding.id}${rest}\n    ${said}`)
    }
  }
  if (declared.length) {
    console.log('Breaks a client, and declared:')
    for (const { finding, reason } of declared) {
      console.log(`${describe(finding)}\n    Reason: ${reason}`)
    }
  }
  if (undeclared.length) {
    console.error(`Breaks a client of the API, compared with ${against}:`)
    for (const finding of undeclared) console.error(describe(finding))
    console.error(
      `\nKeep the old form working, or declare the change in ${DECLARED},\n` +
        'one line for each, with your reason in place of ' +
        `${PLACEHOLDER}:\n`
    )
    for (const finding of undeclared) {
      console.error(`${keyOf(finding)}: ${PLACEHOLDER}`)
    }
  }
  if (unused.length) {
    console.error(`\n${DECLARED} declares a change this branch does not make:`)
    for (const { line } of unused) console.error(`  ${line}`)
  }
  if (undeclared.length || unused.length) return 1

  console.log(`No undeclared breaking change, compared with ${against}.`)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(`The check could not run. ${error.message}`)
    process.exitCode = 2
  }
}
