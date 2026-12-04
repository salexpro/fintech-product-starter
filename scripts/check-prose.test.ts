import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  anchorsOf,
  checkProse,
  githubSlug,
  HYPE_WORDS,
  maskCode,
  proseFiles,
} from './check-prose.mjs'

// Runs the prose check against throwaway repositories with problems
// planted on known lines, and against clean ones.

const SCRIPT = fileURLToPath(new URL('./check-prose.mjs', import.meta.url))
const REPO = fileURLToPath(new URL('..', import.meta.url))

// Written out, so this file holds no dash that the check would read as
// prose if it were ever pointed at it
const EM = '\u2014'
const EN = '\u2013'

let root: string

function write(files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

/** The findings as "file:line: message", the way the script prints them. */
function findings() {
  return checkProse(root).problems.map(
    ({ file, line, message }) => `${file}:${line}: ${message}`
  )
}

const lines = (...text: string[]) => text.join('\n')

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'check-prose-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('the files it reads', () => {
  it('reads the root .md files and everything under docs, and nothing else', () => {
    write({
      'README.md': 'Hello.\n',
      'SECURITY.md': 'Hello.\n',
      'notes.txt': `A note ${EM} not Markdown.\n`,
      'docs/guide.md': 'Hello.\n',
      'docs/adr/0001-first.md': 'Hello.\n',
      'packages/kit/README.md': `A package ${EM} out of scope.\n`,
      'src/page.md': `Source ${EM} out of scope.\n`,
    })
    expect(proseFiles(root)).toEqual([
      'README.md',
      'SECURITY.md',
      'docs/adr/0001-first.md',
      'docs/guide.md',
    ])
    expect(findings()).toEqual([])
  })
})

describe('dashes', () => {
  it('finds an em dash, an en dash and a spaced double hyphen in prose', () => {
    write({
      'README.md': lines(
        '# Title',
        '',
        `One thing ${EM} and another.`,
        `Pages 1${EN}3.`,
        'A pause -- in ASCII.',
        'A flag such as --no-verify in prose is not a dash.'
      ),
    })
    expect(findings()).toEqual([
      'README.md:3: has an em dash. Use a colon, commas or two sentences',
      'README.md:4: has an en dash. Use a colon, commas or two sentences',
      'README.md:5: has a double hyphen. Use a colon, commas or two sentences',
    ])
  })

  it('skips fenced and indented code blocks and inline code', () => {
    write({
      'README.md': lines(
        '# Title',
        '',
        '```bash',
        `echo "a ${EM} b" -- seamless`,
        '```',
        '',
        '~~~~',
        `${EN} robust`,
        '~~~~',
        '',
        'The number is',
        '',
        `    a ${EM} b, robust`,
        '',
        `Inline \`a ${EM} b\` and \`\`c \` ${EN} d\`\` are code.`,
        `Code across lines: \`first part ${EM}`,
        `second part\` ends here.`,
        '',
        '- A list item',
        '',
        `    goes on here ${EM} and this is prose.`
      ),
    })
    expect(findings()).toEqual([
      'README.md:21: has an em dash. Use a colon, commas or two sentences',
    ])
  })

  it('finds a dash written as an HTML entity', () => {
    write({
      'README.md': lines(
        '# Title',
        '',
        'One &mdash; two.',
        'One &#8212; two, and one &#x2014; two.',
        'Pages 1&ndash;3, 4&#8211;5 and 6&#X2013;7.',
        'In code: `&mdash;` and `&ndash;` are fine.'
      ),
    })
    expect(findings()).toEqual([
      'README.md:3: has an em dash. Use a colon, commas or two sentences',
      'README.md:4: has an em dash. Use a colon, commas or two sentences',
      'README.md:4: has an em dash. Use a colon, commas or two sentences',
      'README.md:5: has an en dash. Use a colon, commas or two sentences',
      'README.md:5: has an en dash. Use a colon, commas or two sentences',
      'README.md:5: has an en dash. Use a colon, commas or two sentences',
    ])
  })

  it('finds a double hyphen after a word at the end of a line', () => {
    write({
      'README.md': lines(
        '# Title',
        '',
        'A sentence that breaks off --',
        'and goes on. Another breaks off -- ',
        'too.',
        '--',
        'A flag at the end, such as --force',
        '',
        '| a | b |',
        '| --- | --- |'
      ),
    })
    expect(findings()).toEqual([
      'README.md:3: has a double hyphen. Use a colon, commas or two sentences',
      'README.md:4: has a double hyphen. Use a colon, commas or two sentences',
    ])
  })

  it('reads a lone backtick as plain text', () => {
    write({
      'README.md': lines(
        'A lone ` tick.',
        '',
        `Then ${EM} prose.`,
        'And `code`.'
      ),
    })
    expect(findings()).toEqual([
      'README.md:3: has an em dash. Use a colon, commas or two sentences',
    ])
  })
})

describe('hype words', () => {
  it('finds each word in any case, with or without its hyphens', () => {
    write({
      'docs/guide.md': lines(
        '# Guide',
        '',
        'A Seamless flow.',
        'It is state of the art,',
        'and battle',
        'tested, and productionready.',
        'Robustness is a different word, and so is "powerfully".'
      ),
    })
    expect(findings()).toEqual([
      'docs/guide.md:3: says "Seamless". Say what it does instead',
      'docs/guide.md:4: says "state of the art". Say what it does instead',
      'docs/guide.md:5: says "battle tested". Say what it does instead',
      'docs/guide.md:6: says "productionready". Say what it does instead',
    ])
  })

  it('skips code and the targets of links', () => {
    write({
      'README.md': lines(
        '# Title',
        '',
        'Run `seamless --robust` to see it.',
        'See [the page](https://example.org/robust-and-seamless).',
        'Or https://example.org/powerful as a bare address.'
      ),
    })
    expect(findings()).toEqual([])
  })

  it('reads link text as prose', () => {
    write({ 'README.md': 'See [a powerful page](https://example.org).\n' })
    expect(findings()).toEqual([
      'README.md:1: says "powerful". Say what it does instead',
    ])
  })
})

describe('links', () => {
  beforeEach(() => {
    write({
      'docs/guide.md': lines(
        '# Guide',
        '',
        '## Leaving `parked`',
        '',
        "## The record's story",
        '',
        '## Repeat',
        '',
        '## Repeat',
        '',
        '<a id="custom-anchor"></a>',
        '',
        '```md',
        '## Not a heading',
        '```'
      ),
      'docs/adr/0001-first.md': '# 0001: First\n',
      'scripts/tool.mjs': '// a tool\n',
    })
  })

  it('accepts links to files, folders and headings that exist', () => {
    write({
      'README.md': lines(
        '# Title',
        '',
        '## Section',
        '',
        '[Guide](docs/guide.md), [leaving](docs/guide.md#leaving-parked),',
        '[story](docs/guide.md#the-records-story), [first](docs/guide.md#repeat),',
        '[second](docs/guide.md#repeat-1), [custom](docs/guide.md#custom-anchor),',
        '[folder](docs/adr), [folder](docs/adr/), [tool](scripts/tool.mjs#L1),',
        '[here](#section), [root](/docs/guide.md), [<angle>](<docs/guide.md>),',
        '[titled](docs/guide.md "The guide"), [query](docs/guide.md?plain=1),',
        '![image](docs/guide.md), [mail](mailto:someone@example.org),',
        '[site](https://example.org/missing.md#nowhere)',
        '',
        '[ref]: docs/adr/0001-first.md'
      ),
      'docs/adr/0002-second.md': lines(
        '# 0002: Second',
        '',
        'After [0001](0001-first.md#0001-first) and the',
        '[guide](../guide.md#leaving-parked).'
      ),
    })
    expect(findings()).toEqual([])
  })

  it('finds a missing file, a missing heading and a link out of the repo', () => {
    write({
      'README.md': lines(
        '# Title',
        '',
        'See [the deploy guide](docs/deploy.md).',
        'See [a heading](docs/guide.md#not-there) and',
        '[a code heading](docs/guide.md#not-a-heading).',
        'See [the wrong case](docs/Guide.md) and [up](../outside.md).',
        'See [nothing here](#nowhere).',
        '',
        '[ref]: docs/missing.md',
        '',
        '<a href="docs/gone.md">gone</a> and <img src="docs/missing.png" alt="">'
      ),
    })
    expect(findings()).toEqual([
      'README.md:3: links to docs/deploy.md, which does not exist',
      'README.md:4: links to the heading #not-there in docs/guide.md, which it does not have',
      'README.md:5: links to the heading #not-a-heading in docs/guide.md, which it does not have',
      'README.md:6: links to docs/Guide.md, which does not exist',
      'README.md:6: links to ../outside.md, which is outside the repo',
      'README.md:7: links to the heading #nowhere in README.md, which it does not have',
      'README.md:9: links to docs/missing.md, which does not exist',
      'README.md:11: links to docs/gone.md, which does not exist',
      'README.md:11: links to docs/missing.png, which does not exist',
    ])
  })

  it('reports a link wrapped over two lines on the line of its target', () => {
    write({
      'README.md': lines('# Title', '', 'See [the', 'guide](docs/nope.md).'),
    })
    expect(findings()).toEqual([
      'README.md:4: links to docs/nope.md, which does not exist',
    ])
  })

  it('reads a footnote definition as prose, not as a link', () => {
    write({
      'README.md': lines(
        '# Title',
        '',
        'A claim.[^1]',
        '',
        '[^1]: docs/nope.md is a path in a note.',
        '[^2]: A robust note.'
      ),
    })
    expect(findings()).toEqual([
      'README.md:6: says "robust". Say what it does instead',
    ])
  })

  it('does not read a link inside code', () => {
    write({
      'README.md': lines(
        '# Title',
        '',
        '`[a](docs/nope.md)`',
        '',
        '```md',
        '[b](docs/nope.md)',
        '```'
      ),
    })
    expect(findings()).toEqual([])
  })
})

describe('headings', () => {
  it('names anchors the way GitHub does', () => {
    expect(githubSlug('1. Look before you touch')).toBe(
      '1-look-before-you-touch'
    )
    expect(githubSlug('The ledger: four steps, three states')).toBe(
      'the-ledger-four-steps-three-states'
    )
    expect(githubSlug('Read the record\u2019s story')).toBe(
      'read-the-records-story'
    )
    expect(githubSlug('ops_reviewer and the API')).toBe(
      'ops_reviewer-and-the-api'
    )
    expect([...anchorsOf('# A `b` [c](d.md) *e*\n# A b c e\n')]).toEqual([
      'a-b-c-e',
      'a-b-c-e-1',
    ])
  })

  it('numbers repeated headings as GitHub does', () => {
    expect([
      ...anchorsOf(
        lines(
          '# Repeat 1',
          '# Repeat',
          '# Repeat',
          '# Repeat',
          '# A',
          '# A',
          '# A 1'
        )
      ),
    ]).toEqual([
      'repeat-1',
      'repeat',
      'repeat-2',
      'repeat-3',
      'a',
      'a-1',
      'a-1-1',
    ])
  })

  it('keeps underscores inside words and code, and drops those of emphasis', () => {
    expect([
      ...anchorsOf(
        lines(
          '# The _first_ step and `snake_case`',
          '# Roles: ops_reviewer and __init__',
          '# An escaped \\_name\\_ and `*stars*`'
        )
      ),
    ]).toEqual([
      'the-first-step-and-snake_case',
      'roles-ops_reviewer-and-init',
      'an-escaped-_name_-and-stars',
    ])
  })

  it('masks code without moving a line', () => {
    const text = 'a `b` c\n```\nd\n```\ne'
    const masked = maskCode(text)
    expect(masked.length).toBe(text.length)
    expect(masked.split('\n')).toHaveLength(5)
    expect(masked).not.toContain('b')
    expect(masked).not.toContain('d')
  })
})

describe('the script', () => {
  const run = () =>
    spawnSync(process.execPath, [SCRIPT, '--root', root], { encoding: 'utf8' })

  it('prints each problem as file:line and fails', () => {
    write({
      'README.md': lines('# Title', '', `One ${EM} two.`),
      'docs/guide.md': lines('# Guide', '', 'See [x](missing.md).'),
    })
    const result = run()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'README.md:3: has an em dash. Use a colon, commas or two sentences'
    )
    expect(result.stderr).toContain(
      'docs/guide.md:3: links to docs/missing.md, which does not exist'
    )
    expect(result.stderr).toContain('2 problem(s) in 2 file(s)')
  })

  it('passes a clean repo', () => {
    write({ 'README.md': '# Title\n\nPlain words.\n' })
    const result = run()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('1 file(s) read, nothing to fix')
  })
})

describe('CONTRIBUTING.md', () => {
  it('lists the same hype words the check uses', () => {
    const text = readFileSync(join(REPO, 'CONTRIBUTING.md'), 'utf8')
    const section = text.slice(text.indexOf('<!-- hype-words -->'))
    const listed = [
      ...section
        .slice(0, section.indexOf('<!-- /hype-words -->'))
        .matchAll(/`([^`]+)`/g),
    ].map((match) => match[1])
    expect(listed).toEqual(HYPE_WORDS)
  })
})
