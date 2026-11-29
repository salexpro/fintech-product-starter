#!/usr/bin/env node
// Leak scan: fails when tracked files, file names, commit messages or author
// emails contain a term from a private denylist, or when a binary asset
// changed without being approved in assets.lock.json.
//
// The denylist is never committed. It comes from, in order:
//   1. the LEAK_DENYLIST environment variable (CI secret, one term per line)
//   2. the file in LEAK_DENYLIST_FILE
//   3. ~/.config/leak-scan/denylist.txt
// Without a denylist the scan fails closed.
//
// Denylist format: one term per line, # for comments. Plain terms match case
// insensitively, and their words may be joined by up to 16 characters that
// are not letters or digits, line breaks included. So "acme corp" also
// matches "AcmeCorp", "acme-corp", "acme, corp", "acme -- corp" and a term
// wrapped across two lines. Text is compared as it is and in NFKC form
// without zero-width and other invisible format characters, so full-width
// letters and a zero-width space inside a word do not hide a term. Lines
// that start with re: are regular expressions (case insensitive; ^ and $
// match at each line).
//
// Reports name the rule number and the location only, never the matched
// text, because CI logs of a public repo are public. A path that itself
// matches a rule is shown as [redacted <hash>] instead.
//
// Usage:
//   node scripts/leak-scan.mjs                 scan tracked files + unpushed commits
//   node scripts/leak-scan.mjs --range A..B    scan tracked files + commits in range
//   node scripts/leak-scan.mjs --history       scan tracked files + every commit
//   node scripts/leak-scan.mjs --approve-assets  record current binary hashes
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ASSETS_LOCK = 'assets.lock.json'
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const option = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

const git = (...cmd) =>
  execFileSync('git', cmd, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })

const loadDenylist = () => {
  if (process.env.LEAK_DENYLIST?.trim()) return process.env.LEAK_DENYLIST
  const file =
    process.env.LEAK_DENYLIST_FILE ??
    join(homedir(), '.config', 'leak-scan', 'denylist.txt')
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Text in NFKC form, so full-width letters and other compatibility forms
// read as plain ones, and without zero-width and other invisible format
// characters
const normalise = (text) => text.normalize('NFKC').replace(/\p{Cf}/gu, '')

// Between the words of a plain term: up to 16 characters that are not
// letters or digits, line breaks included
const GAP = '[^\\p{L}\\p{N}]{0,16}'

const compileRules = (text) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      // Texts are tested whole, so m keeps ^ and $ matching at each line
      if (line.startsWith('re:')) return new RegExp(line.slice(3), 'im')
      const words = normalise(line)
        .split(/[\s\-_./]+/)
        .filter(Boolean)
        .map(escape)
      return new RegExp(words.join(GAP), 'iu')
    })

const lineOf = (text, index) => text.slice(0, index).split('\n').length

const isBinary = (buf) => buf.subarray(0, 8000).includes(0)

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

const main = () => {
  const denylist = loadDenylist()
  if (!denylist) {
    console.error(
      'leak-scan: no denylist found (LEAK_DENYLIST, LEAK_DENYLIST_FILE or ~/.config/leak-scan/denylist.txt). Failing closed.'
    )
    process.exit(2)
  }
  const rules = compileRules(denylist)
  const findings = []
  // The rules that match a text, each with the line of its first match
  const matches = (text) => {
    const texts = [text]
    const normalised = normalise(text)
    if (normalised !== text) texts.push(normalised)
    const hits = []
    rules.forEach((rule, i) => {
      for (const t of texts) {
        const match = rule.exec(t)
        if (match) {
          hits.push({ rule: i, line: lineOf(t, match.index) })
          break
        }
      }
    })
    return hits
  }
  // A location that itself matches a rule, such as a path, would print the
  // term. Show a hash of it instead.
  const safe = (where) =>
    matches(where).length ? `[redacted ${sha256(where).slice(0, 12)}]` : where
  const report = (rule, where) =>
    findings.push(`rule #${rule + 1} in ${safe(where)}`)
  const check = (text, where) => {
    for (const { rule } of matches(text)) report(rule, where)
  }

  // Tracked files: names and contents. A text file is tested whole, so a
  // term wrapped across lines still matches.
  const files = git('ls-files', '-z').split('\0').filter(Boolean)
  const lock = existsSync(ASSETS_LOCK)
    ? JSON.parse(readFileSync(ASSETS_LOCK, 'utf8'))
    : {}
  const binaries = {}
  for (const file of files) {
    check(file, `path ${safe(file)}`)
    if (!existsSync(file)) continue
    const buf = readFileSync(file)
    if (isBinary(buf)) {
      binaries[file] = sha256(buf)
      continue
    }
    for (const { rule, line } of matches(buf.toString('utf8')))
      report(rule, `${safe(file)}:${line}`)
  }

  if (flag('--approve-assets')) {
    const sorted = Object.fromEntries(Object.entries(binaries).sort())
    writeFileSync(ASSETS_LOCK, `${JSON.stringify(sorted, null, 2)}\n`)
    console.log(
      `leak-scan: recorded ${Object.keys(sorted).length} binary assets`
    )
  } else {
    for (const [file, hash] of Object.entries(binaries)) {
      if (lock[file] !== hash)
        findings.push(
          `unapproved binary ${safe(file)} (review it, then run pnpm leak-scan --approve-assets)`
        )
    }
  }

  // Commits: messages, author and committer names and emails
  const range = flag('--history')
    ? ['--all']
    : option('--range')
      ? [option('--range')]
      : ['HEAD', '--not', '--remotes']
  const log = git(
    'log',
    ...range,
    '--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B%x1e'
  )
  for (const record of log.split('\x1e')) {
    const [sha, ...fields] = record.trim().split('\x1f')
    if (!sha) continue
    check(fields.join('\n'), `commit ${sha.slice(0, 10)}`)
  }

  if (findings.length) {
    console.error(`leak-scan: ${findings.length} finding(s)`)
    for (const f of [...new Set(findings)]) console.error(`  ${f}`)
    process.exit(1)
  }
  console.log(`leak-scan: clean (${files.length} files, ${rules.length} rules)`)
}

main()
