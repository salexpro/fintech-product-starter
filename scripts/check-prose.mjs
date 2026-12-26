#!/usr/bin/env node
// Prose check: pnpm check:prose
//
// Reads the Markdown a reader opens first, README.md and the other .md
// files at the root of the repo and every .md file under docs/, and
// fails on:
//   - an em dash or an en dash, typed or written as an HTML entity
//     (&mdash; &#8212; &#x2014;, and the same for the en dash), or two
//     hyphens standing in for one: with a space on each side, or after a
//     word at the end of a line. Write two sentences, or use a colon or
//     commas.
//   - a word from HYPE_WORDS below, in any case, with or without its
//     hyphens. Say what the code does instead.
//   - a link to a file in the repo that does not exist, or to a heading
//     that the file does not have. Anchors follow the way GitHub names
//     headings. Links to other sites are not fetched.
// Each finding is printed as file:line and a sentence.
//
// Fenced code blocks, indented code blocks and inline code are skipped
// for dashes and words, since a command or a value may hold either. So
// are the targets of links. Links are checked wherever they render as
// links, which is everywhere but code.
//
// The parser is small on purpose and knows the Markdown these docs use:
// ATX headings (# Title), fences of backticks or tildes, inline code
// across line breaks, inline links, reference definitions, and href and
// src in HTML. A footnote definition ([^1]: text) is prose, not a
// link. It does not know setext headings (a title underlined with ===
// or ---), so write headings with #.
//
// Usage:
//   node scripts/check-prose.mjs [--root <dir>]
//     --root checks another directory as if it were the repo (the tests
//     use it). It defaults to the current directory.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Words that praise instead of saying what something does. Each one is
 * matched as a whole word, in any case, and a hyphen in it may also be
 * a space or nothing: "state of the art" and "battletested" count too.
 * CONTRIBUTING.md prints this list, and a test keeps the two equal.
 */
export const HYPE_WORDS = [
  'battle-tested',
  'best-in-class',
  'blazing',
  'blazingly',
  'bulletproof',
  'cutting-edge',
  'effortless',
  'effortlessly',
  'enterprise-grade',
  'game-changing',
  'next-generation',
  'powerful',
  'production-grade',
  'production-ready',
  'revolutionary',
  'robust',
  'seamless',
  'seamlessly',
  'state-of-the-art',
  'world-class',
]

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const HYPE_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}_-])(?:${HYPE_WORDS.map((word) =>
    word.split('-').map(escapeRegExp).join('[-\\s]?')
  ).join('|')})(?![\\p{L}\\p{N}_-])`,
  'giu'
)

const DASHES = [
  { pattern: /\u2014|&(?:mdash|#8212|#x2014);/gi, name: 'an em dash' },
  { pattern: /\u2013|&(?:ndash|#8211|#x2013);/gi, name: 'an en dash' },
  {
    pattern: /(?<=\S)[ \t]+--(?:[ \t]+(?=\S)|[ \t]*$)/gm,
    name: 'a double hyphen',
  },
]

/** Replaces every character but a line break with a space. */
const blank = (text) => text.replace(/[^\n]/g, ' ')

/** Blanks [start, end) of text, keeping offsets and line breaks. */
function blankRange(text, start, end) {
  return text.slice(0, start) + blank(text.slice(start, end)) + text.slice(end)
}

const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/

function indentOf(line) {
  let width = 0
  for (const char of line) {
    if (char === ' ') width += 1
    else if (char === '\t') width += 4 - (width % 4)
    else break
  }
  return width
}

/**
 * Which lines are code blocks: fenced, or indented by four spaces after
 * a blank line outside a list. Inside a list an indented line is the
 * item going on, not code.
 */
export function codeBlockLines(lines) {
  const code = new Array(lines.length).fill(false)
  let fence = null
  let inList = false
  let afterBlank = true
  let inIndentedCode = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (fence) {
      code[index] = true
      const close = line.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/)
      if (
        close &&
        close[1][0] === fence.char &&
        close[1].length >= fence.length
      ) {
        fence = null
      }
      continue
    }
    const open = line.match(FENCE)
    // A backtick fence cannot have a backtick in its info string
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = { char: open[1][0], length: open[1].length }
      code[index] = true
      afterBlank = false
      inIndentedCode = false
      continue
    }
    if (line.trim() === '') {
      afterBlank = true
      continue
    }
    if (indentOf(line) >= 4 && !inList && (afterBlank || inIndentedCode)) {
      code[index] = true
      inIndentedCode = true
      afterBlank = false
      continue
    }
    inIndentedCode = false
    if (LIST_ITEM.test(line)) inList = true
    else if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) inList = false
    else if (indentOf(line) === 0 && afterBlank) inList = false
    afterBlank = false
  }
  return code
}

/**
 * The text with every code block and every inline code span blanked
 * out, at the same offsets, so a finding keeps its line number.
 */
export function maskCode(text) {
  const lines = text.split('\n')
  const code = codeBlockLines(lines)
  let masked = lines.map((line, i) => (code[i] ? blank(line) : line)).join('\n')

  // Inline code: a run of backticks up to the next run of the same
  // length, within one paragraph. A run with no partner is plain text.
  let index = 0
  while (index < masked.length) {
    const char = masked[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (char !== '`') {
      index += 1
      continue
    }
    let length = 1
    while (masked[index + length] === '`') length += 1
    const closing = new RegExp(`(?<!\`)\`{${length}}(?!\`)`, 'g')
    closing.lastIndex = index + length
    const match = closing.exec(masked)
    const between = match ? masked.slice(index + length, match.index) : ''
    if (match && !/\n[ \t]*\n/.test(between)) {
      const end = match.index + length
      masked = blankRange(masked, index, end)
      index = end
    } else {
      index += length
    }
  }
  return masked
}

const INLINE_LINK =
  /!?\[((?:\\.|[^[\]\\]|\[(?:\\.|[^[\]\\])*\])*)\]\([ \t]*\n?[ \t]*(<[^<>\n]*>|(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))*)(?:[ \t]*\n?[ \t]*(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*\)/g
const REFERENCE_DEFINITION =
  /^ {0,3}\[(?!\^)(?:\\.|[^[\]\\])+\]:[ \t]*\n?[ \t]*(<[^<>\n]*>|\S+)/gm
const HTML_LINK =
  /<(?:a|img|source)\b[^>]*?\s(?:href|src)\s*=\s*(["'])(.*?)\1/gi
const BARE_URL = /\bhttps?:\/\/[^\s<>()[\]]+/g

/**
 * Every link in text whose code is already masked, with the offset of
 * its target: inline links and images, reference definitions, and href
 * and src in HTML.
 */
export function findLinks(masked) {
  const links = []
  for (const match of masked.matchAll(INLINE_LINK)) {
    const target = match[2]
    const offset = match.index + match[0].lastIndexOf(target, match[0].length)
    links.push({ target, offset })
  }
  for (const match of masked.matchAll(REFERENCE_DEFINITION)) {
    const target = match[1]
    links.push({ target, offset: match.index + match[0].lastIndexOf(target) })
  }
  for (const match of masked.matchAll(HTML_LINK)) {
    const target = match[2]
    links.push({ target, offset: match.index + match[0].lastIndexOf(target) })
  }
  return links
}

/**
 * The prose of a file: code masked, and the targets of links and bare
 * addresses masked too, since a URL is not a sentence.
 */
export function proseOf(text) {
  let masked = maskCode(text)
  for (const { target, offset } of findLinks(masked)) {
    if (target.length > 0) {
      masked = blankRange(masked, offset, offset + target.length)
    }
  }
  for (const match of masked.matchAll(BARE_URL)) {
    masked = blankRange(masked, match.index, match.index + match[0].length)
  }
  return masked
}

/**
 * The anchor GitHub gives a heading: lower case, every character that is
 * not a letter, a digit, a space, a hyphen or an underscore removed,
 * then each space turned into a hyphen.
 */
export function githubSlug(heading) {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-')
}

/** A heading's text as it renders: no markup, no code ticks, no escapes. */
function headingText(raw) {
  // An escaped underscore is a character, not emphasis
  const ESCAPED_UNDERSCORE = '\uE000'
  const plain = (segment) =>
    segment
      .replace(/\\_/g, ESCAPED_UNDERSCORE)
      .replace(/!?\[((?:\\.|[^[\]\\])*)\](?:\([^)]*\)|\[[^\]]*\])/g, '$1')
      .split(/<[^>]+>/)
      .join('')
      .replace(/\*+|~~/g, '')
      // Emphasis with underscores opens before a word and closes after
      // one. An underscore inside a word, as in snake_case, stays.
      .replace(/(^|[^\p{L}\p{N}_])_+|_+(?=[^\p{L}\p{N}]|$)/gu, '$1')
      .replace(/\\(.)/g, '$1')
      .replaceAll(ESCAPED_UNDERSCORE, '_')
  // Code renders as it is written, without its ticks
  let text = ''
  let last = 0
  for (const match of raw.matchAll(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g)) {
    const code = match[2]
    text += plain(raw.slice(last, match.index))
    text += /^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code
    last = match.index + match[0].length
  }
  return (text + plain(raw.slice(last))).trim()
}

/**
 * The anchors a Markdown file has: its headings, in order, and its HTML
 * ids. A heading whose anchor is taken gets the next free number, as
 * GitHub counts them: "repeat", "repeat-1", "repeat-2", skipping a
 * number that another heading's own anchor already holds.
 */
export function anchorsOf(text) {
  const anchors = new Set()
  const seen = new Map()
  const unique = (base) => {
    let slug = base
    while (seen.has(slug)) {
      seen.set(base, seen.get(base) + 1)
      slug = `${base}-${seen.get(base)}`
    }
    seen.set(slug, 0)
    return slug
  }
  const lines = text.split('\n')
  const code = codeBlockLines(lines)
  lines.forEach((line, index) => {
    if (code[index]) return
    const heading = line.match(
      /^ {0,3}#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/
    )
    if (!heading) return
    anchors.add(unique(githubSlug(headingText(heading[1] ?? ''))))
  })
  for (const match of maskCode(text).matchAll(
    /<[a-z][^>]*?\s(?:id|name)\s*=\s*(["'])(.*?)\1/gi
  )) {
    anchors.add(match[2])
  }
  return anchors
}

/** Whether path exists with exactly this case, on any file system. */
function existsExactly(root, path) {
  if (!existsSync(join(root, path))) return false
  let current = root
  for (const part of path.split(sep).filter(Boolean)) {
    if (!readdirSync(current).includes(part)) return false
    current = join(current, part)
  }
  return true
}

/** The .md files the check reads, relative to root, in a fixed order. */
export function proseFiles(root) {
  const files = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && extname(entry.name) === '.md')
    .map((entry) => entry.name)
  const walk = (dir) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && extname(entry.name) === '.md') files.push(path)
    }
  }
  if (existsSync(join(root, 'docs'))) walk('docs')
  return files.sort()
}

const lineOf = (text, offset) => text.slice(0, offset).split('\n').length

/** What is wrong with one link, or null when it holds. */
function linkProblem(root, file, rawTarget, readAnchors) {
  let target = rawTarget.trim()
  if (target.startsWith('<') && target.endsWith('>')) {
    target = target.slice(1, -1)
  }
  if (target === '') return 'has an empty link'
  // Another site, an email address or a protocol: not checked
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) {
    return null
  }
  const hash = target.indexOf('#')
  const pathPart = (hash === -1 ? target : target.slice(0, hash)).replace(
    /\?.*$/,
    ''
  )
  const fragment = hash === -1 ? null : target.slice(hash + 1)
  let decoded
  try {
    decoded = decodeURIComponent(pathPart)
  } catch {
    return `links to ${rawTarget}, which is not a valid address`
  }
  const resolved =
    decoded === ''
      ? file
      : normalize(
          decoded.startsWith('/')
            ? decoded.slice(1)
            : join(dirname(file), decoded)
        ).replace(/[\\/]+$/, '')
  if (resolved === '..' || resolved.startsWith(`..${sep}`)) {
    return `links to ${rawTarget}, which is outside the repo`
  }
  const shown = resolved.split(sep).join('/')
  if (resolved !== '.' && !existsExactly(root, resolved)) {
    return `links to ${shown}, which does not exist`
  }
  if (fragment === null || fragment === '') return null
  if (
    extname(resolved) !== '.md' ||
    statSync(join(root, resolved)).isDirectory()
  ) {
    return null
  }
  let anchor
  try {
    anchor = decodeURIComponent(fragment)
  } catch {
    return `links to ${rawTarget}, which is not a valid address`
  }
  if (!readAnchors(resolved).has(anchor)) {
    return `links to the heading #${anchor} in ${shown}, which it does not have`
  }
  return null
}

/** Every problem in one file, in the order they appear. */
export function checkText(root, file, text, readAnchors) {
  const problems = []
  const prose = proseOf(text)
  for (const { pattern, name } of DASHES) {
    for (const match of prose.matchAll(pattern)) {
      problems.push({
        file,
        line: lineOf(text, match.index),
        message: `has ${name}. Use a colon, commas or two sentences`,
      })
    }
  }
  for (const match of prose.matchAll(HYPE_PATTERN)) {
    problems.push({
      file,
      line: lineOf(text, match.index),
      message: `says "${match[0].replace(/\s+/g, ' ')}". Say what it does instead`,
    })
  }
  for (const { target, offset } of findLinks(maskCode(text))) {
    const problem = linkProblem(root, file, target, readAnchors)
    if (problem) {
      problems.push({ file, line: lineOf(text, offset), message: problem })
    }
  }
  return problems.sort((a, b) => a.line - b.line)
}

/** Every problem in the repo at root. */
export function checkProse(root) {
  const anchors = new Map()
  const readAnchors = (path) => {
    if (!anchors.has(path)) {
      anchors.set(path, anchorsOf(readFileSync(join(root, path), 'utf8')))
    }
    return anchors.get(path)
  }
  const files = proseFiles(root)
  const problems = files.flatMap((file) =>
    checkText(root, file, readFileSync(join(root, file), 'utf8'), readAnchors)
  )
  return { files, problems }
}

function main(argv) {
  const rootIndex = argv.indexOf('--root')
  const root = rootIndex === -1 ? process.cwd() : argv[rootIndex + 1]
  if (rootIndex !== -1 && !root) {
    console.error('check-prose: --root needs a directory')
    return 2
  }
  const { files, problems } = checkProse(root)
  if (problems.length > 0) {
    for (const { file, line, message } of problems) {
      console.error(`${file.split(sep).join('/')}:${line}: ${message}`)
    }
    console.error(
      `\ncheck-prose: ${problems.length} problem(s) in ${files.length} file(s). The rules are in CONTRIBUTING.md.`
    )
    return 1
  }
  console.log(`check-prose: ${files.length} file(s) read, nothing to fix`)
  return 0
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = main(process.argv.slice(2))
}
