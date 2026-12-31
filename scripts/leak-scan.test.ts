import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// Runs scripts/leak-scan.mjs against throwaway repositories with a
// made-up denylist. The real denylist is never read: LEAK_DENYLIST_FILE
// points at the fake one, and HOME at the temporary directory too.

const SCRIPT = fileURLToPath(new URL('./leak-scan.mjs', import.meta.url))
const ZERO = '0'.repeat(40)

// Invented terms, rule #1 to rule #6
const DENYLIST = [
  '# terms for the tests',
  'zebra crossing',
  'quokka',
  're:^wombat-[0-9]{3}$',
  "heron's nest",
  'pike & perch',
  'otter and badger',
].join('\n')

// "Zebra Crossing" with %C2%A0 for the space and the second word written
// as escapes, in one run of escapes that %E9 (é in Latin-1) makes invalid
// UTF-8
const MIXED_RUN = 'Zebra%C2%A0%43%72%6F%73%73%69%6E%67%E9'

type Files = Record<string, string | Buffer | null>

let root: string
let repo: string
let env: NodeJS.ProcessEnv

const run = (cmd: string, args: string[], input = '') =>
  spawnSync(cmd, args, { cwd: repo, env, input })

const git = (...args: string[]) => {
  const result = run('git', args)
  if (result.status !== 0)
    throw new Error(`git ${args[0]} failed: ${result.stderr}`)
  return result.stdout.toString().trim()
}

// git with input on stdin
const gitIn = (input: string, ...args: string[]) => {
  const result = run('git', args, input)
  if (result.status !== 0)
    throw new Error(`git ${args[0]} failed: ${result.stderr}`)
  return result.stdout.toString().trim()
}

const write = (files: Files) => {
  for (const [path, content] of Object.entries(files)) {
    const file = join(repo, path)
    if (content === null) {
      rmSync(file)
      continue
    }
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
}

// Replaces the made-up denylist for one test
const denylist = (text: string | Buffer) =>
  writeFileSync(join(root, 'denylist.txt'), text)

const commit = (message: string, files: Files = {}, ...extra: string[]) => {
  write(files)
  git('add', '-A')
  git(
    'commit',
    '-q',
    '--allow-empty',
    '--cleanup=verbatim',
    '-m',
    message,
    ...extra
  )
  return git('rev-parse', 'HEAD')
}

const scan = (args: string[] = [], stdin = '', timeout?: number) => {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: repo,
    env,
    input: stdin,
    timeout,
  })
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
  }
}

// One line of what git writes to a pre-push hook
const push = (
  localRef: string,
  local: string,
  remoteRef: string,
  remote: string
) => `${localRef} ${local} ${remoteRef} ${remote}\n`

const short = (sha: string) => sha.slice(0, 10)

// Starts with a NUL byte, so the scan treats it as binary
const image = (text = '') =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d]),
    Buffer.from(text),
  ])

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'leak-scan-'))
  repo = join(root, 'repo')
  mkdirSync(repo)
  writeFileSync(join(root, 'denylist.txt'), DENYLIST)
  // Only what the scan and git need, so nothing from the shell running the
  // tests (a real denylist, GIT_DIR in a hook) reaches them
  env = {
    NODE_ENV: 'test',
    PATH: process.env.PATH,
    HOME: root,
    LEAK_DENYLIST: '',
    LEAK_DENYLIST_FILE: join(root, 'denylist.txt'),
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  }
  git('init', '-q', '-b', 'main')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('leak scan', () => {
  it('passes a clean repository', () => {
    commit('docs: add a readme', { 'README.md': 'Hello\n' })
    const { status, output } = scan()
    expect(status).toBe(0)
    expect(output).toMatch(/leak-scan: clean \(1 commits/)
  })

  it('fails closed without a denylist', () => {
    commit('docs: add a readme', { 'README.md': 'Hello\n' })
    rmSync(join(root, 'denylist.txt'))
    const { status, output } = scan()
    expect(status).toBe(2)
    expect(output).toMatch(/no denylist found/)
  })

  it('lets a fork push without a list, and says that nothing was checked', () => {
    commit('docs: add a readme', { 'README.md': 'Hello\n' })
    rmSync(join(root, 'denylist.txt'))
    env.LEAK_SCAN_OPTIONAL = '1'
    const { status, output } = scan()
    expect(status).toBe(0)
    expect(output).toMatch(/nothing was checked/)
  })

  it('scans what is committed, not the copy on disk', () => {
    const sha = commit('docs: add notes', { 'notes.md': 'zebra crossing\n' })
    write({ 'notes.md': 'nothing to see\n' })
    const { status, output } = scan()
    expect(status).toBe(1)
    expect(output).toContain(`rule #1 in notes.md:1 in commit ${short(sha)}`)
  })

  it('scans a branch pushed while another one is checked out', () => {
    const base = commit('docs: add a readme', { 'README.md': 'Hello\n' })
    git('remote', 'add', 'origin', 'https://example.invalid/repo.git')
    git('update-ref', 'refs/remotes/origin/main', base)
    git('checkout', '-q', '-b', 'feature')
    const feature = commit('docs: add notes', { 'notes.md': 'quokka\n' })
    git('checkout', '-q', 'main')

    // main has nothing to push and a clean tree
    expect(scan().status).toBe(0)

    const { status, output } = scan(
      ['--pre-push'],
      push('refs/heads/feature', feature, 'refs/heads/feature', ZERO)
    )
    expect(status).toBe(1)
    expect(output).toContain(
      `rule #2 in notes.md:1 in commit ${short(feature)}`
    )
  })

  it("finds a term that only an older commit's blob holds", () => {
    const base = commit('docs: add a readme', { 'README.md': 'Hello\n' })
    const added = commit('docs: add notes', { 'notes.md': 'quokka\n' })
    commit('docs: remove notes', { 'notes.md': null })

    const range = scan(['--range', `${base}..HEAD`])
    expect(range.status).toBe(1)
    expect(range.output).toContain(
      `rule #2 in notes.md:1 in commit ${short(added)}`
    )
    expect(scan(['--history']).status).toBe(1)
  })

  it("finds a term in an older commit's path and keeps the path out of the output", () => {
    const base = commit('docs: add a readme', { 'README.md': 'Hello\n' })
    const added = commit('docs: add notes', {
      'docs/Zebra-Crossing.md': 'Hello\n',
    })
    commit('docs: rename the notes', {
      'docs/Zebra-Crossing.md': null,
      'docs/notes.md': 'Hello\n',
    })

    const { status, output } = scan(['--range', `${base}..HEAD`])
    expect(status).toBe(1)
    expect(output).toMatch(
      new RegExp(
        `rule #1 in path \\[redacted [0-9a-f]{12}\\] in commit ${short(added)}`
      )
    )
    expect(output).not.toMatch(/zebra/i)
  })

  it('matches a term wrapped across lines or split by several separators', () => {
    commit('docs: add notes', {
      'wrapped.md': 'We met at the zebra\ncrossing on Monday.\n',
      'dashes.md': 'zebra -- crossing\n',
      'comma.md': 'zebra,  crossing\n',
      'far.md': 'A zebra, and much later on the road, a crossing.\n',
    })
    const { status, output } = scan()
    expect(status).toBe(1)
    expect(output).toContain('rule #1 in wrapped.md:1')
    expect(output).toContain('rule #1 in dashes.md:1')
    expect(output).toContain('rule #1 in comma.md:1')
    expect(output).not.toContain('far.md')
  })

  it('reads full-width letters and ignores zero-width characters', () => {
    commit('docs: add notes', {
      'wide.md': 'ｚｅｂｒａ crossing\n',
      'hidden.md': 'quo\u200bkka\n',
    })
    const { output } = scan()
    expect(output).toContain('rule #1 in wide.md:1')
    expect(output).toContain('rule #2 in hidden.md:1')
  })

  it('reads a space or line break written as an entity or an escape', () => {
    const files = {
      'nbsp.html': '<p>Zebra&nbsp;Crossing</p>\n',
      'decimal.html': '<p>Zebra&#160;Crossing</p>\n',
      'hex.html': '<p>Zebra&#xA0;Crossing</p>\n',
      'newline.json': '{ "text": "Zebra\\nCrossing" }\n',
      'crlf.json': '{ "text": "Zebra\\r\\nCrossing" }\n',
      'tab.json': '{ "text": "Zebra\\tCrossing" }\n',
      'unicode.ts': "const text = 'Zebra\\u00a0Crossing'\n",
      'braces.ts': "const text = 'Zebra\\u{20}Crossing'\n",
      'byte.ts': "const text = 'Zebra\\xa0Crossing'\n",
      'url.txt': 'https://example.com/?q=zebra%20crossing\n',
      'form.txt': 'https://example.com/?q=zebra+crossing\n',
      'jsx.tsx': "<p>Zebra{' '}Crossing</p>\n",
    }
    commit('docs: add notes', files)
    const { output } = scan()
    for (const file of Object.keys(files))
      expect(output).toContain(`rule #1 in ${file}:1`)
  })

  it('reads a term that needs decoding inside the attributes of a tag', () => {
    const files = {
      'link.html':
        '<a href="https://maps.example.com/search?q=Zebra%20Crossing">Map</a>\n',
      'image.html': '<img alt="Pike &amp; Perch">\n',
      'meta.html': '<meta content="Heron&#39;s Nest">\n',
      'trans.tsx': '<Trans defaults="Zebra&nbsp;Crossing" />\n',
    }
    commit('docs: add pages', files)
    const { output } = scan()
    expect(output).toContain('rule #1 in link.html:1')
    expect(output).toContain('rule #5 in image.html:1')
    expect(output).toContain('rule #4 in meta.html:1')
    expect(output).toContain('rule #1 in trans.tsx:1')
  })

  it('reads markup between the words of a term as a gap', () => {
    const files = {
      'strong.html': '<p><strong>Zebra</strong> Crossing</p>\n',
      'break.html': '<p>Zebra<br>Crossing</p>\n',
      'closed.tsx': '<p>Zebra<br />Crossing</p>\n',
      'spans.tsx':
        '<span>Zebra</span>{\' \'}<span className="x">Crossing</span>\n',
    }
    commit('docs: add notes', {
      ...files,
      // A tag is one gap, not a way to skip text
      'apart.html': `<p>Zebra</p>\n${'<p>filler</p>'.repeat(3)}\n<p>Crossing</p>\n`,
    })
    const { output } = scan()
    for (const file of Object.keys(files))
      expect(output).toContain(`rule #1 in ${file}:1`)
    expect(output).not.toContain('apart.html')
  })

  it('lets any amount of whitespace and a comment marker join two lines', () => {
    const indent = ' '.repeat(24)
    commit('docs: add notes', {
      'indented.md': `The zebra\n${indent}crossing\n`,
      'slashes.ts': `// the zebra\n${indent}// crossing\n`,
      'stars.ts': `/**\n * the zebra\n${indent}* crossing\n */\n`,
      'hash.sh': `# the zebra\n${indent}# crossing\n`,
      'quote.md': `> the zebra\n${indent}> crossing\n`,
      'dashes.sql': `-- the zebra\n${indent}-- crossing\n`,
      'too-far.md': `zebra ${'-'.repeat(17)} crossing\n`,
    })
    const { output } = scan()
    expect(output).toContain('rule #1 in indented.md:1')
    expect(output).toContain('rule #1 in slashes.ts:1')
    expect(output).toContain('rule #1 in stars.ts:2')
    expect(output).toContain('rule #1 in hash.sh:1')
    expect(output).toContain('rule #1 in quote.md:1')
    expect(output).toContain('rule #1 in dashes.sql:1')
    // Other characters still count, up to 16
    expect(output).not.toContain('too-far.md')
  })

  it('treats an apostrophe inside a term as optional, in any form', () => {
    const [curly, modifier] = [0x2019, 0x2bc].map((c) =>
      String.fromCodePoint(c)
    )
    commit('docs: add notes', {
      'straight.md': "Dinner at Heron's Nest\n",
      'curly.md': `Dinner at Heron${curly}s Nest\n`,
      'modifier.md': `Dinner at Heron${modifier}s Nest\n`,
      'none.md': 'Dinner at Herons Nest\n',
      'named.html': 'Dinner at Heron&rsquo;s Nest\n',
      'numeric.html': 'Dinner at Heron&#39;s Nest\n',
      'other.md': 'The heron sat on its nest\n',
    })
    const { output } = scan()
    for (const file of [
      'straight.md',
      'curly.md',
      'modifier.md',
      'none.md',
      'named.html',
      'numeric.html',
    ])
      expect(output).toContain(`rule #4 in ${file}:1`)
    expect(output).not.toContain('other.md')
  })

  it('decodes percent escapes as UTF-8', () => {
    commit('docs: add notes', {
      'curly.txt': 'https://example.com/?q=Heron%E2%80%99s%20Nest\n',
      'nbsp.txt': 'https://example.com/?q=Zebra%C2%A0Crossing\n',
      // %80 alone is not UTF-8, so it is left as it is, and %5A still
      // gives the Z
      'broken.txt': 'https://example.com/?q=%80%5Aebra%20Crossing\n',
      'mixed.txt': `https://example.com/?q=${MIXED_RUN}\n`,
    })
    const { output } = scan()
    expect(output).toContain('rule #4 in curly.txt:1')
    expect(output).toContain('rule #1 in nbsp.txt:1')
    expect(output).toContain('rule #1 in broken.txt:1')
    expect(output).toContain('rule #1 in mixed.txt:1')
  })

  it('redacts a path whose term needs percent decoding', () => {
    const sha = commit('docs: add notes', { [`${MIXED_RUN}.md`]: 'Hello\n' })
    const { status, output } = scan()
    expect(status).toBe(1)
    expect(output).toMatch(
      new RegExp(
        `rule #1 in path \\[redacted [0-9a-f]{12}\\] in commit ${short(sha)}`
      )
    )
    expect(output).not.toMatch(/zebra/i)
  })

  it('reads a named entity it does not know as a space', () => {
    commit('docs: add notes', {
      'known.html': 'Zebra&ensp;Crossing\n',
      'object.html': 'Zebra&constructor;Crossing\n',
    })
    const { output } = scan()
    expect(output).toContain('rule #1 in known.html:1')
    expect(output).toContain('rule #1 in object.html:1')
  })

  it('reads an escaped or doubled apostrophe and percent-encoded text', () => {
    const files = {
      'backslash.ts': "const place = 'Dinner at Heron\\'s Nest'\n",
      'doubled.sql': "INSERT INTO places VALUES ('Heron''s Nest');\n",
      'apostrophe.txt': 'https://example.com/?q=Heron%27s%20Nest\n',
      'ampersand.txt': 'https://example.com/?q=Pike%20%26%20Perch\n',
    }
    commit('docs: add notes', files)
    const { output } = scan()
    expect(output).toContain('rule #4 in backslash.ts:1')
    expect(output).toContain('rule #4 in doubled.sql:1')
    expect(output).toContain('rule #4 in apostrophe.txt:1')
    expect(output).toContain('rule #5 in ampersand.txt:1')
  })

  it('reads & and the word and as the same, and + as either', () => {
    commit('docs: add notes', {
      'amp.md': 'Lunch at Pike & Perch\n',
      'tight.md': 'Lunch at Pike&Perch\n',
      'and.md': 'Lunch at Pike and Perch\n',
      'plus.md': 'Lunch at Pike + Perch\n',
      'entity.html': 'Lunch at Pike &amp; Perch\n',
      'written.md': 'Otter & Badger\n',
      'apart.md': 'A pike, a perch\n',
    })
    const { output } = scan()
    for (const file of [
      'amp.md',
      'tight.md',
      'and.md',
      'plus.md',
      'entity.html',
    ])
      expect(output).toContain(`rule #5 in ${file}:1`)
    // The rule says "and", the text "&"
    expect(output).toContain('rule #6 in written.md:1')
    expect(output).not.toContain('apart.md')
  })

  it('anchors a regex rule at each line', () => {
    commit('docs: add notes', {
      'own-line.md': 'Intro\nwombat-123\n',
      'inline.md': 'a wombat-123 here\n',
    })
    const { output } = scan()
    expect(output).toContain('rule #3 in own-line.md:2')
    expect(output).not.toContain('inline.md')
  })

  it('reads a whole message, even after a 0x1E byte', () => {
    const sha = commit('docs: add a readme\n\nSee\x1ethe quokka', {
      'README.md': 'Hello\n',
    })
    const { status, output } = scan()
    expect(status).toBe(1)
    expect(output).toContain(`rule #2 in commit ${short(sha)}`)
  })

  it("checks a commit's author", () => {
    const sha = commit(
      'docs: add a readme',
      { 'README.md': 'Hello\n' },
      '--author=Quokka Fan <fan@example.com>'
    )
    expect(scan().output).toContain(`rule #2 in commit ${short(sha)}`)
  })

  it('reads the objects a push sends, not local replacements', () => {
    // git replace makes git show another object in place of one. The push
    // still sends the original.
    const added = commit('docs: add notes', { 'notes.md': 'quokka\n' })
    const cleanFile = join(root, 'clean.txt')
    writeFileSync(cleanFile, 'Hello\n')
    git(
      'replace',
      git('rev-parse', 'HEAD:notes.md'),
      git('hash-object', '-w', cleanFile)
    )
    const blob = scan()
    expect(blob.status).toBe(1)
    expect(blob.output).toContain(
      `rule #2 in notes.md:1 in commit ${short(added)}`
    )

    git('replace', '-d', git('rev-parse', 'HEAD:notes.md'))
    write({ 'notes.md': null })
    const told = commit('docs: notes for the quokka')
    const stand = git(
      'commit-tree',
      `${told}^{tree}`,
      '-p',
      `${told}^`,
      '-m',
      'docs: notes'
    )
    git('replace', told, stand)
    const message = scan()
    expect(message.status).toBe(1)
    expect(message.output).toContain(`rule #2 in commit ${short(told)}`)
  })

  it('reads the target of a symlink', () => {
    write({ 'README.md': 'Hello\n' })
    symlinkSync('zebra-crossing/notes.md', join(repo, 'link'))
    const sha = commit('docs: add a link')
    expect(scan().output).toContain(`rule #1 in link:1 in commit ${short(sha)}`)
  })

  it('checks the message of a pushed tag', () => {
    commit('docs: add a readme', { 'README.md': 'Hello\n' })
    git('tag', '-a', 'v1.0.0', '-m', 'Release for the quokka')
    const tag = git('rev-parse', 'refs/tags/v1.0.0')

    const { status, output } = scan(
      ['--pre-push'],
      push('refs/tags/v1.0.0', tag, 'refs/tags/v1.0.0', ZERO)
    )
    expect(status).toBe(1)
    expect(output).toContain(`rule #2 in tag ${short(tag)}`)
    expect(scan(['--history']).output).toContain(`rule #2 in tag ${short(tag)}`)
  })

  describe('signatures', () => {
    const block = (kind: string, body: string) =>
      [`-----BEGIN ${kind}-----`, body, `-----END ${kind}-----`].join('\n')
    const stamp = 'Test <test@example.com> 1700000000 +0000'

    // A tag object as git writes it: headers, the message, then the
    // signature at the end
    const tagObject = (name: string, target: string, body: string) => {
      const sha = gitIn(
        [
          `object ${target}`,
          'type commit',
          `tag ${name}`,
          `tagger ${stamp}`,
          '',
          body,
        ].join('\n'),
        'mktag'
      )
      git('update-ref', `refs/tags/${name}`, sha)
      return sha
    }

    it('scans a block that only looks like a signature in a commit message', () => {
      const shas = ['SIGNED MESSAGE', 'PGP SIGNATURE'].map((kind) =>
        commit(`docs: add notes\n\n${block(kind, 'quokka')}\n`)
      )
      const { output } = scan()
      for (const sha of shas)
        expect(output).toContain(`rule #2 in commit ${short(sha)}`)
    })

    it('leaves out the signature at the end of a tag, and scans the rest', () => {
      const head = commit('docs: add a readme', { 'README.md': 'Hello\n' })
      // Base64 in a real signature can spell a short term by chance
      const signed = tagObject(
        'v1.0.0',
        head,
        `Release\n${block('PGP SIGNATURE', 'quokka')}\n`
      )
      const message = tagObject(
        'v1.1.0',
        head,
        `Release for the zebra crossing\n${block('SSH SIGNATURE', 'AAAA')}\n`
      )
      // Only the last block is the signature. One before it is text.
      const earlier = tagObject(
        'v1.2.0',
        head,
        [
          'Release',
          block('PGP SIGNATURE', 'quokka'),
          'More notes',
          block('PGP SIGNATURE', 'AAAA'),
          '',
        ].join('\n')
      )
      const { output } = scan(['--history'])
      expect(output).not.toContain(`tag ${short(signed)}`)
      expect(output).toContain(`rule #1 in tag ${short(message)}`)
      expect(output).toContain(`rule #2 in tag ${short(earlier)}`)
    })

    it('reads the end of a tag that is not a signature', () => {
      const head = commit('docs: add a readme', { 'README.md': 'Hello\n' })
      // quokka (rule #2) is valid base64, so each of these is read only
      // because of what is wrong with its shape
      const bodies = [
        // A start line with no END line after it
        'Release\n-----BEGIN PGP SIGNATURE-----\nquokka\n',
        // The same at the start of the message
        '-----BEGIN SSH SIGNATURE-----\nquokka\n',
        // Text after the END line
        `Release\n${block('PGP SIGNATURE', 'AAAA')}\nThanks, quokka\n`,
        // An END line of another kind
        'Release\n-----BEGIN SSH SIGNATURE-----\nquokka\n-----END PGP SIGNATURE-----\n',
        // More on the start line, and the same on the END line
        'Release\n-----BEGIN PGP SIGNATURE----- quokka\nAAAA\n-----END PGP SIGNATURE----- quokka\n',
        // Words, not base64
        `Notes\n\n${block('PGP MESSAGE', 'quoted from the quokka list')}\n`,
      ]
      const tags = bodies.map((body, i) => tagObject(`v1.${i}.0`, head, body))
      const { output } = scan(['--history'])
      for (const tag of tags)
        expect(output).toContain(`rule #2 in tag ${short(tag)}`)
    })

    // Signatures as signers write them, made with throwaway keys. The PGP
    // one has an armor header and a checksum line, as in the example of
    // git's gitformat-signature documentation.
    const SSH_SIGNATURE = [
      '-----BEGIN SSH SIGNATURE-----',
      'U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgrLHnaZ0k9v/M5NKKH4AOX5MIYs',
      '6/dkCLCDjXbqKrrDMAAAADZ2l0AAAAAAAAAAZzaGE1MTIAAABTAAAAC3NzaC1lZDI1NTE5',
      'AAAAQLZGrhVbmb8M9iMsbEaXFmGzVRXQ9VMvGZNxy0nMKT9GYpIpE0q8xC0XX0jclD279n',
      'dUGlAO/2Fi7pCp68SerQ8=',
      '-----END SSH SIGNATURE-----',
    ].join('\n')
    const pgpSignature = (header: string) =>
      [
        '-----BEGIN PGP SIGNATURE-----',
        header,
        '',
        'iJEEABYKADkWIQScXffAqvle8SBfCFj4UWmqizJKfwUCaw2qFxsUgAAAAAAEAA5t',
        'YW51MiwyLjUrMS4xMiwwLDMACgkQ+FFpqosySn+jBAD8DQ5/fKqtflHiFmEoAwtX',
        'oRy+VstrFXDMpOJXrFpubOABALaCmmV1LNzKVqgt9e3O00giurmjbRlAqgd9T5FR',
        '/u4G',
        '=rq5x',
        '-----END PGP SIGNATURE-----',
      ].join('\n')
    // Rules that match only inside those signatures, then a term
    const PROBES = 're:U1NIU0lH\nre:iJEEABYKADkW\nzebra crossing\n'

    it('leaves out a real signature, but reads its armor headers', () => {
      denylist(PROBES)
      const head = commit('docs: add a readme', { 'README.md': 'Hello\n' })
      const ssh = tagObject('v1.0.0', head, `Release\n${SSH_SIGNATURE}\n`)
      const pgp = tagObject(
        'v1.1.0',
        head,
        `Release\n${pgpSignature('Version: GnuPG v2')}\n`
      )
      const comment = tagObject(
        'v1.2.0',
        head,
        `Release\n${pgpSignature('Comment: the zebra crossing')}\n`
      )
      const { output } = scan(['--history'])
      expect(output).not.toContain(`tag ${short(ssh)}`)
      expect(output).not.toContain(`tag ${short(pgp)}`)
      expect(output).toContain(`rule #3 in tag ${short(comment)}`)
      expect(output).not.toContain(`rule #2 in tag ${short(comment)}`)
    })

    // A merge commit that holds a tag in its mergetag header, as git
    // writes one when it merges a signed tag
    const mergeOf = (head: string, tag: string, body: string) => {
      const embedded = [
        `object ${head}`,
        'type commit',
        `tag ${tag}`,
        `tagger ${stamp}`,
        '',
        body,
      ]
      const merge = gitIn(
        [
          `tree ${git('rev-parse', 'HEAD^{tree}')}`,
          `parent ${head}`,
          `author ${stamp}`,
          `committer ${stamp}`,
          `mergetag ${embedded[0]}`,
          ...embedded
            .slice(1)
            .join('\n')
            .split('\n')
            .map((line) => ` ${line}`),
          '',
          `Merge tag ${tag}`,
          '',
        ].join('\n'),
        'hash-object',
        '-t',
        'commit',
        '-w',
        '--stdin'
      )
      git('update-ref', `refs/heads/${tag}`, merge)
      return merge
    }

    it('leaves out the signature of a tag a merge commit holds', () => {
      const head = commit('docs: add a readme', { 'README.md': 'Hello\n' })
      const merge = mergeOf(
        head,
        'v0.9.0',
        `Notes for the zebra crossing\n${block('PGP SIGNATURE', 'quokka')}`
      )
      const { output } = scan(['--history'])
      expect(output).toContain(`rule #1 in commit ${short(merge)}`)
      expect(output).not.toContain(`rule #2 in commit ${short(merge)}`)
    })

    // A commit object written by hand, with header lines git never writes
    const commitWithHeaders = (name: string, headers: string[]) => {
      const head = git('rev-parse', 'HEAD')
      const id = gitIn(
        [
          `tree ${git('rev-parse', 'HEAD^{tree}')}`,
          `parent ${head}`,
          `author ${stamp}`,
          `committer ${stamp}`,
          ...headers,
          '',
          'Merge',
          '',
        ].join('\n'),
        'hash-object',
        '-t',
        'commit',
        '-w',
        '--stdin'
      )
      git('update-ref', `refs/heads/${name}`, id)
      return id
    }

    it('reads a header line that holds more than an object id or a signature', () => {
      const head = commit('docs: add a readme', { 'README.md': 'Hello\n' })
      const held = (line: string) => [
        `mergetag ${line}`,
        ' type commit',
        ' tag v1',
        ` tagger ${stamp}`,
        ' ',
        ' msg',
      ]
      const commits = [
        commitWithHeaders('a', held('object zebra crossing')),
        commitWithHeaders('b', held(`object ${head} zebra crossing`)),
        commitWithHeaders('c', [
          `mergetag object ${head}`,
          ' type commit',
          ' tag v1',
          ' gpgsig zebra crossing',
          ' ',
          ' msg',
        ]),
        commitWithHeaders('d', ['gpgsig zebra crossing']),
        commitWithHeaders('e', ['gpgsig-sha256 zebra', ' crossing']),
      ]
      const { output } = scan(['--history'])
      for (const id of commits)
        expect(output).toContain(`rule #1 in commit ${short(id)}`)
    })

    it('leaves out a gpgsig header that has the shape of a signature', () => {
      commit('docs: add a readme', { 'README.md': 'Hello\n' })
      const signed = commitWithHeaders(
        'signed',
        block('PGP SIGNATURE', 'quokka')
          .split('\n')
          .map((line, index) => (index === 0 ? `gpgsig ${line}` : ` ${line}`))
      )
      const { output } = scan(['--history'])
      expect(output).not.toContain(`commit ${short(signed)}`)
    })

    it('leaves out a real signature that a merge commit holds', () => {
      denylist(PROBES)
      const head = commit('docs: add a readme', { 'README.md': 'Hello\n' })
      const merges = [
        mergeOf(head, 'v0.9.0', `Release\n${SSH_SIGNATURE}`),
        mergeOf(
          head,
          'v0.9.1',
          `Release\n${pgpSignature('Version: GnuPG v2')}`
        ),
      ]
      const { output } = scan(['--history'])
      for (const merge of merges)
        expect(output).not.toContain(`commit ${short(merge)}`)
    })

    it('reads the end of a tag a merge commit holds when it is not a signature', () => {
      const head = commit('docs: add a readme', { 'README.md': 'Hello\n' })
      const merges = [
        mergeOf(head, 'v0.9.0', 'Notes\n-----BEGIN PGP SIGNATURE-----\nquokka'),
        mergeOf(
          head,
          'v0.9.1',
          `Notes\n${block('PGP SIGNATURE', 'AAAA')}\nfor the quokka`
        ),
      ]
      const { output } = scan(['--history'])
      for (const merge of merges)
        expect(output).toContain(`rule #2 in commit ${short(merge)}`)
    })
  })

  it('checks the name of a pushed ref and keeps it out of the output', () => {
    const sha = commit('docs: add a readme', { 'README.md': 'Hello\n' })
    const { status, output } = scan(
      ['--pre-push'],
      push('refs/heads/main', sha, 'refs/heads/quokka-notes', ZERO)
    )
    expect(status).toBe(1)
    expect(output).toMatch(/rule #2 in ref \[redacted [0-9a-f]{12}\]/)
    expect(output).not.toMatch(/quokka/i)
  })

  describe('pre-push input', () => {
    // Tracking refs show what was last fetched from the fetch URL. The push
    // may go to another repository: a changed URL, a pushurl, or a remote
    // whose branch was rewritten since.
    const fetchedFromAPrivateRemote = () => {
      const added = commit('docs: add notes', { 'notes.md': 'quokka\n' })
      const fetched = commit('docs: remove notes', { 'notes.md': null })
      git('remote', 'add', 'origin', 'https://example.invalid/private.git')
      git(
        'config',
        'remote.origin.pushurl',
        'https://example.invalid/public.git'
      )
      git('update-ref', 'refs/remotes/origin/main', fetched)
      return added
    }

    it('scans a new branch whole, whatever the tracking refs say', () => {
      const added = fetchedFromAPrivateRemote()
      const topic = commit('docs: add a readme', { 'README.md': 'Hello\n' })

      // As the hook used to call it, with the remote's name
      const { status, output } = scan(
        ['--pre-push', 'origin'],
        push('refs/heads/topic', topic, 'refs/heads/topic', ZERO)
      )
      expect(status).toBe(1)
      expect(output).toContain(
        `rule #2 in notes.md:1 in commit ${short(added)}`
      )
    })

    it('does not trust tracking refs in the manual run either', () => {
      const added = fetchedFromAPrivateRemote()
      const { status, output } = scan()
      expect(status).toBe(1)
      expect(output).toContain(
        `rule #2 in notes.md:1 in commit ${short(added)}`
      )
    })

    it('scans an update from the remote sha on', () => {
      commit('docs: add notes', { 'notes.md': 'quokka\n' })
      const published = commit('docs: remove notes', { 'notes.md': null })
      const next = commit('docs: add a readme', { 'README.md': 'Hello\n' })

      const update = scan(
        ['--pre-push'],
        push('refs/heads/main', next, 'refs/heads/main', published)
      )
      expect(update.status).toBe(0)

      // To a remote that has nothing yet, the older commit goes out too
      const fresh = scan(
        ['--pre-push'],
        push('refs/heads/main', next, 'refs/heads/main', ZERO)
      )
      expect(fresh.status).toBe(1)
    })

    it('skips a deletion', () => {
      const sha = commit('docs: add notes', { 'notes.md': 'quokka\n' })
      const { status } = scan(
        ['--pre-push'],
        push('(delete)', ZERO, 'refs/heads/old', sha)
      )
      expect(status).toBe(0)
    })

    it('reads a local ref that holds spaces', () => {
      // git push origin 'main@{1 minute ago}:refs/heads/snap'
      const sha = commit('docs: add notes', { 'notes.md': 'quokka\n' })
      const { status, output } = scan(
        ['--pre-push'],
        push('main@{1 minute ago}', sha, 'refs/heads/snap', ZERO)
      )
      expect(status).toBe(1)
      expect(output).toContain(`rule #2 in notes.md:1 in commit ${short(sha)}`)
    })

    it('fails closed on a line it cannot read', () => {
      const sha = commit('docs: add a readme', { 'README.md': 'Hello\n' })
      for (const line of [
        'refs/heads/main main\n',
        // Four fields, but a name where an object id belongs
        push('refs/heads/main', 'HEAD', 'refs/heads/main', ZERO),
        push('refs/heads/main', sha, 'refs/heads/main', 'main'),
      ])
        expect(scan(['--pre-push'], line).status).toBe(2)
    })

    it('scans more, and does not fail, when the remote sha is not here', () => {
      // After a forced push from another clone
      const unknown = '1'.repeat(40)
      const clean = commit('docs: add a readme', { 'README.md': 'Hello\n' })
      expect(
        scan(
          ['--pre-push'],
          push('refs/heads/main', clean, 'refs/heads/main', unknown)
        ).status
      ).toBe(0)

      const added = commit('docs: add notes', { 'notes.md': 'quokka\n' })
      const next = commit('docs: remove notes', { 'notes.md': null })
      const { status, output } = scan(
        ['--pre-push'],
        push('refs/heads/main', next, 'refs/heads/main', unknown)
      )
      expect(status).toBe(1)
      expect(output).toContain(
        `rule #2 in notes.md:1 in commit ${short(added)}`
      )
    })
  })

  describe('binaries', () => {
    const approve = () => {
      git('add', '-A')
      expect(scan(['--approve-assets']).status).toBe(0)
    }

    it('asks for a review of a new binary', () => {
      commit('feat: add a logo', { 'logo.png': image() })
      const { status, output } = scan()
      expect(status).toBe(1)
      expect(output).toMatch(/unapproved binary logo\.png at/)
    })

    it('accepts a binary once it is approved', () => {
      write({ 'logo.png': image() })
      approve()
      commit('feat: add a logo')
      expect(scan().status).toBe(0)
    })

    it('gates an older version that a later commit replaced', () => {
      const base = commit('chore: add the asset lock', {
        'assets.lock.json': '{}\n',
      })
      const first = commit('feat: add a logo', { 'logo.png': image('one') })
      write({ 'logo.png': image('two') })
      approve()
      commit('feat: change the logo')

      const { status, output } = scan(['--range', `${base}..HEAD`])
      expect(status).toBe(1)
      expect(output).toContain(
        `unapproved binary logo.png in commit ${short(first)}`
      )
    })

    it('accepts an older version approved in its own commit', () => {
      const base = commit('chore: add the asset lock', {
        'assets.lock.json': '{}\n',
      })
      write({ 'logo.png': image('one') })
      approve()
      commit('feat: add a logo')
      write({ 'logo.png': image('two') })
      approve()
      commit('feat: change the logo')

      expect(scan(['--range', `${base}..HEAD`]).status).toBe(0)
    })

    it('does not gate older binaries in --history, where the push modes do', () => {
      // The commit has a lock, so it is not skipped as older than the gate
      commit('chore: add the asset lock', { 'assets.lock.json': '{}\n' })
      const added = commit('feat: add a photo', { 'photo.png': image() })
      commit('feat: remove the photo', { 'photo.png': null })

      expect(scan(['--history']).status).toBe(0)
      const manual = scan()
      expect(manual.status).toBe(1)
      expect(manual.output).toContain(
        `unapproved binary photo.png in commit ${short(added)}`
      )
    })

    it('gates a binary in an older commit of a pushed range', () => {
      const base = commit('chore: add the asset lock', {
        'assets.lock.json': '{}\n',
      })
      const added = commit('feat: add a logo', { 'logo.png': image() })
      const removed = commit('feat: remove the logo', { 'logo.png': null })
      const { status, output } = scan(
        ['--pre-push'],
        push('refs/heads/main', removed, 'refs/heads/main', base)
      )
      expect(status).toBe(1)
      expect(output).toContain(
        `unapproved binary logo.png in commit ${short(added)}`
      )
    })

    it('gates binaries in the pre-push mode the hook uses', () => {
      const base = commit('chore: add the asset lock', {
        'assets.lock.json': '{}\n',
      })
      const added = commit('feat: add a logo', { 'logo.png': image() })
      const refused = scan(
        ['--pre-push'],
        push('refs/heads/main', added, 'refs/heads/main', base)
      )
      expect(refused.status).toBe(1)
      expect(refused.output).toMatch(/unapproved binary logo\.png at/)

      approve()
      const approved = commit('chore: approve the logo')
      const passed = scan(
        ['--pre-push'],
        push('refs/heads/main', approved, 'refs/heads/main', base)
      )
      expect(passed.status).toBe(0)
    })

    it('passes an old tip whose binary was approved later, by its hash', () => {
      const old = commit('feat: add a logo', { 'logo.png': image('one') })
      git('tag', '-a', 'v1.0.0', '-m', 'First release')
      const tag = git('rev-parse', 'refs/tags/v1.0.0')
      approve()
      const main = commit('chore: add the asset lock')

      // The tag's commit has no lock. HEAD's lock has the same bytes.
      const asTag = scan(
        ['--pre-push'],
        push('refs/tags/v1.0.0', tag, 'refs/tags/v1.0.0', ZERO)
      )
      expect(asTag.status).toBe(0)
      const asBranch = scan(
        ['--pre-push'],
        push('refs/heads/old', old, 'refs/heads/old', ZERO)
      )
      expect(asBranch.status).toBe(0)

      // CI checks the tag out and scans it from the default branch
      git('checkout', '-q', '--detach', 'v1.0.0')
      expect(scan(['--range', `${main}..refs/tags/v1.0.0`]).status).toBe(0)
    })

    it('still refuses an old tip whose binary nobody approved', () => {
      const old = commit('feat: add a logo', { 'logo.png': image('one') })
      write({ 'logo.png': image('two') })
      approve()
      commit('feat: change the logo')

      const { status, output } = scan(
        ['--pre-push'],
        push('refs/heads/old', old, 'refs/heads/old', ZERO)
      )
      expect(status).toBe(1)
      expect(output).toContain(
        `unapproved binary logo.png at commit ${short(old)}`
      )
    })

    it('reads the text inside a binary', () => {
      write({ 'logo.png': image('tEXtAuthor\0quokka\0') })
      approve()
      const sha = commit('feat: add a logo')
      expect(scan().output).toContain(
        `rule #2 in logo.png in commit ${short(sha)}`
      )
    })

    it('decodes entities in binary metadata, such as XMP in an image', () => {
      // XML has to write & as &amp;
      const xmp = (text: string) =>
        image(`<x:xmpmeta><dc:creator>${text}</dc:creator></x:xmpmeta>`)
      write({
        'amp.png': xmp('Pike &amp; Perch'),
        'nbsp.png': xmp('Zebra&#160;Crossing'),
      })
      approve()
      const sha = commit('feat: add images')
      const { output } = scan()
      expect(output).toContain(`rule #5 in amp.png in commit ${short(sha)}`)
      expect(output).toContain(`rule #1 in nbsp.png in commit ${short(sha)}`)
    })

    it('decodes XMP written as attributes on one line', () => {
      write({
        'xmp.png': image(
          '<rdf:Description rdf:about="" dc:creator="Pike &amp; Perch"/>'
        ),
      })
      approve()
      const sha = commit('feat: add an image')
      expect(scan().output).toContain(
        `rule #5 in xmp.png in commit ${short(sha)}`
      )
    })

    it('decodes percent escapes in binary metadata', () => {
      write({ 'xmp.png': image(`<x:xmpmeta>q=${MIXED_RUN}</x:xmpmeta>`) })
      approve()
      const sha = commit('feat: add an image')
      expect(scan().output).toContain(
        `rule #1 in xmp.png in commit ${short(sha)}`
      )
    })

    it('redacts a path that holds a tag with a term in it', () => {
      const path = '<i title="Zebra&nbsp;Crossing">.png'
      const sha = commit('feat: add an image', { [path]: image() })
      const { status, output } = scan()
      expect(status).toBe(1)
      expect(output).toMatch(
        new RegExp(
          `rule #1 in path \\[redacted [0-9a-f]{12}\\] in commit ${short(sha)}`
        )
      )
      expect(output).toMatch(/unapproved binary \[redacted [0-9a-f]{12}\]/)
      expect(output).not.toMatch(/zebra/i)
    })

    it('reads UTF-16 text in either byte order, at an even or odd offset', () => {
      const little = Buffer.from('quokka', 'utf16le')
      const big = Buffer.from(little).swap16()
      const odd = Buffer.from([0x41])
      const files = {
        // PDF document information: big-endian after a byte order mark
        'big.pdf': Buffer.concat([image(), Buffer.from([0xfe, 0xff]), big]),
        'odd-little.bin': Buffer.concat([image(), odd, little]),
        'odd-big.bin': Buffer.concat([image(), odd, big]),
      }
      write(files)
      approve()
      const sha = commit('feat: add documents')
      const { output } = scan()
      for (const file of Object.keys(files))
        expect(output).toContain(`rule #2 in ${file} in commit ${short(sha)}`)
    })

    describe('a ref that points to a tree or a blob', () => {
      it('checks the paths of the tree and gates its binaries', () => {
        commit('docs: add a readme', { 'README.md': 'Hello\n' })
        write({ 'docs/Zebra-Crossing.md': 'Hello\n', 'logo.png': image() })
        git('add', '-A')
        const tree = git('write-tree')
        git('tag', '-a', 'snapshot', '-m', 'A snapshot', tree)
        const tag = git('rev-parse', 'refs/tags/snapshot')
        git('reset', '-q', '--hard')

        for (const { status, output } of [
          scan(
            ['--pre-push'],
            push('refs/tags/snapshot', tag, 'refs/tags/snapshot', ZERO)
          ),
          scan(['--history']),
        ]) {
          expect(status).toBe(1)
          expect(output).toMatch(
            new RegExp(
              `rule #1 in path \\[redacted [0-9a-f]{12}\\] in tree ${short(tree)}`
            )
          )
          expect(output).toContain(
            `unapproved binary logo.png at tree ${short(tree)}`
          )
        }
      })

      it('gates a binary blob that a ref points to', () => {
        commit('docs: add a readme', { 'README.md': 'Hello\n' })
        const file = join(root, 'raw.bin')
        writeFileSync(file, image())
        const blob = git('hash-object', '-w', file)
        git('update-ref', 'refs/tags/raw', blob)

        const { status, output } = scan(
          ['--pre-push'],
          push('refs/tags/raw', blob, 'refs/tags/raw', ZERO)
        )
        expect(status).toBe(1)
        expect(output).toContain(`unapproved binary blob ${short(blob)}`)
      })
    })

    describe('--approve-assets', () => {
      const HASH = '[0-9a-f]{64}'
      const approveNow = () => {
        git('add', '-A')
        const result = scan(['--approve-assets'])
        expect(result.status).toBe(0)
        return result.output
      }

      it('lists each entry it adds, changes or removes, and no other', () => {
        write({ 'logo.png': image('one'), 'icon.png': image('icon') })
        const first = approveNow()
        expect(first).toMatch(new RegExp(`added icon\\.png ${HASH}`))
        expect(first).toMatch(new RegExp(`added logo\\.png ${HASH}`))
        commit('feat: add a logo and an icon')
        const iconEntry = new RegExp(`"icon\\.png": "${HASH}"`)

        write({ 'logo.png': image('two'), 'badge.png': image('badge') })
        const second = approveNow()
        expect(second).toMatch(
          new RegExp(`changed logo\\.png ${HASH} -> ${HASH}`)
        )
        expect(second).toMatch(new RegExp(`added badge\\.png ${HASH}`))
        expect(second).not.toContain('icon.png')
        expect(readFileSync(join(repo, 'assets.lock.json'), 'utf8')).toMatch(
          iconEntry
        )
        commit('feat: change the logo, add a badge')

        write({ 'icon.png': null })
        const third = approveNow()
        expect(third).toMatch(new RegExp(`removed icon\\.png ${HASH}`))
        expect(third).not.toContain('logo.png')
        commit('feat: remove the icon')

        expect(approveNow()).toMatch(/no changes/)
      })

      it('handles files named like the properties of an object', () => {
        const names = ['__proto__', 'constructor', 'toString']
        write(Object.fromEntries(names.map((name) => [name, image(name)])))
        const added = approveNow()
        for (const name of names)
          expect(added).toMatch(new RegExp(`added ${name} ${HASH}`))
        expect(added).not.toContain('changed')
        const lock = JSON.parse(
          readFileSync(join(repo, 'assets.lock.json'), 'utf8')
        )
        expect(Object.keys(lock).sort()).toEqual(names)
        commit('feat: add oddly named images')
        expect(scan().status).toBe(0)

        write({ toString: null })
        expect(approveNow()).toMatch(new RegExp(`removed toString ${HASH}`))
      })

      it('redacts a path that matches a rule', () => {
        write({ 'zebra-crossing.png': image() })
        const output = approveNow()
        expect(output).toMatch(
          new RegExp(`added \\[redacted [0-9a-f]{12}\\] ${HASH}`)
        )
        expect(output).not.toMatch(/zebra/i)
      })

      it('redacts a path whose term needs percent decoding', () => {
        write({ [`${MIXED_RUN}.png`]: image() })
        const output = approveNow()
        expect(output).toMatch(
          new RegExp(`added \\[redacted [0-9a-f]{12}\\] ${HASH}`)
        )
        expect(output).not.toMatch(/zebra/i)
      })
    })
  })

  it('fails closed when the base of a range is not here', () => {
    commit('docs: add a readme', { 'README.md': 'Hello\n' })
    const { status } = scan(['--range', `${'1'.repeat(40)}..HEAD`])
    expect(status).toBe(2)
  })

  describe('running time', () => {
    // A pattern that rescans a run of text from each of its characters takes
    // time that grows with the square of the run. Each text below took many
    // seconds that way, and takes well under one now.
    const timed = (args: string[] = []) => {
      const start = Date.now()
      const result = scan(args, '', 25_000)
      return { ...result, ms: Date.now() - start }
    }

    it('decodes a long run of backslashes in linear time', () => {
      commit('docs: add notes', {
        'slashes.txt': `${'\\'.repeat(160_000)}q\n`,
      })
      const { status, ms } = timed()
      expect(status).toBe(0)
      expect(ms).toBeLessThan(4000)
    }, 30_000)

    it('reads unclosed tags and long gaps after a word in linear time', () => {
      const text = [
        `<a ${'x'.repeat(250)}`.repeat(4000),
        '<'.repeat(500_000),
        `zebra${' '.repeat(2000)}${'-'.repeat(16)}${' '.repeat(2000)}x`.repeat(
          250
        ),
        `%${'&#'.repeat(100_000)}`,
      ].join('\n')
      commit('docs: add notes', { 'noise.txt': text })
      const { status, ms } = timed()
      expect(status).toBe(0)
      expect(ms).toBeLessThan(4000)
    }, 30_000)

    it('decodes long runs of percent escapes in linear time', () => {
      const text = [
        '%E2%80%99'.repeat(200_000),
        '%FF'.repeat(300_000),
        '%'.repeat(300_000),
        '%E2%80'.repeat(100_000),
        // Runs that are not UTF-8 but hold sequences that are, and
        // overlong forms that only look like sequences
        '%C2%A0%E9'.repeat(100_000),
        '%C0%AF%E0%80%AF%ED%A0%80'.repeat(40_000),
        // A run that a lone % follows, where a pattern that looks past the
        // run would backtrack through all of it from every escape
        `${'%41'.repeat(200_000)}%zz`,
      ].join('\n')
      commit('docs: add notes', { 'escapes.txt': text })
      const { status, ms } = timed()
      expect(status).toBe(0)
      expect(ms).toBeLessThan(4000)
    }, 30_000)

    it('reads many signature lines in a commit or a tag in linear time', () => {
      const message = join(root, 'message.txt')
      writeFileSync(
        message,
        `docs: add a readme\n\n${'-----BEGIN SSH SIGNATURE-----\n'.repeat(64_000)}`
      )
      write({ 'README.md': 'Hello\n' })
      git('add', '-A')
      git('commit', '-q', '--cleanup=verbatim', '-F', message)
      git('tag', '-a', '--cleanup=verbatim', 'v1.0.0', '-F', message)
      // A signature of 2 MB, the same with a line of text before its END
      // line, and one of armor headers only
      const base64 = `${'QUFB'.repeat(16)}\n`.repeat(32_000)
      const ends = [
        base64,
        `${base64}not base64\n`,
        'Comment: a\n'.repeat(180_000),
      ]
      ends.forEach((end, i) => {
        writeFileSync(
          message,
          `Release\n-----BEGIN PGP SIGNATURE-----\n${end}-----END PGP SIGNATURE-----\n`
        )
        git('tag', '-a', '--cleanup=verbatim', `v2.${i}.0`, '-F', message)
      })
      const { status, ms } = timed(['--history'])
      expect(status).toBe(0)
      expect(ms).toBeLessThan(4000)
    }, 30_000)
  })

  describe('errors', () => {
    it('fails closed on a denylist saved as UTF-16', () => {
      // What Windows PowerShell writes with >
      const terms = 'zebra crossing\r\nquokka\r\n'
      for (const text of [
        Buffer.concat([
          Buffer.from([0xff, 0xfe]),
          Buffer.from(terms, 'utf16le'),
        ]),
        Buffer.from(terms, 'utf16le'),
      ]) {
        denylist(text)
        commit('docs: add notes', { 'notes.md': 'quokka\n' })
        const { status, output } = scan()
        expect(status).toBe(2)
        expect(output).toContain('the denylist is not UTF-8 text')
        expect(output).not.toMatch(/zebra|quokka/i)
      }
    })

    it('fails closed on a denylist that is not valid UTF-8', () => {
      // Saved as Latin-1 or cp1252, the accented letter is one byte that
      // UTF-8 cannot read, so the rule would match nothing
      const term = 'caf\u00e9 cr\u00e8me'
      denylist(Buffer.from(`${term}\nquokka\n`, 'latin1'))
      commit('docs: add notes', { 'notes.md': `A ${term}\n` })
      const { status, output } = scan()
      expect(status).toBe(2)
      expect(output).toContain('the denylist is not UTF-8 text')
      expect(output).not.toMatch(/caf|quokka/i)
    })

    it('splits a denylist on any line ending', () => {
      denylist('zebra crossing\rquokka\r')
      commit('docs: add notes', { 'notes.md': 'A quokka\n' })
      expect(scan().output).toContain('rule #2 in notes.md:1')
    })

    it('fails closed on a rule that would match everywhere', () => {
      for (const [rule, message] of [
        ['---', 'has no letters or digits'],
        ['&', 'has no letters or digits'],
        ["'", 'has no letters or digits'],
        ['and', 'has no letters or digits'],
        ['re:x*', 'matches an empty text'],
      ]) {
        denylist(`quokka\n${rule}\n`)
        commit('docs: add a readme', { 'README.md': 'Hello\n' })
        const { status, output } = scan()
        expect(status).toBe(2)
        expect(output).toContain(`rule #2 ${message}`)
      }
    })

    it('names an invalid regex rule by its number only', () => {
      denylist('quokka\nre:(zebra[crossing\n')
      commit('docs: add a readme', { 'README.md': 'Hello\n' })
      const { status, output } = scan()
      expect(status).toBe(2)
      expect(output).toContain('rule #2 is not a valid regular expression')
      expect(output).not.toMatch(/zebra/i)
    })

    it('fails closed on a denylist without rules', () => {
      denylist('# only a comment\n\n')
      commit('docs: add a readme', { 'README.md': 'Hello\n' })
      const { status, output } = scan()
      expect(status).toBe(2)
      expect(output).toMatch(/no rules/)
    })

    it('does not repeat a ref given to --range', () => {
      commit('docs: add a readme', { 'README.md': 'Hello\n' })
      const { status, output } = scan([
        '--range',
        'refs/tags/zebra-crossing..HEAD',
      ])
      expect(status).toBe(2)
      expect(output).not.toMatch(/zebra/i)
    })

    it('does not repeat what an invalid lock holds', () => {
      commit('feat: add a logo', {
        'logo.png': image(),
        'assets.lock.json': 'zebra crossing\n',
      })
      const { status, output } = scan()
      expect(status).toBe(2)
      expect(output).toContain('is not a valid assets.lock.json')
      expect(output).not.toMatch(/zebra/i)
    })

    it('shows what git printed only when no rule matches it', () => {
      commit('docs: add a readme', { 'README.md': 'Hello\n' })
      // git diff-tree fails on this and prints the value. The git commands
      // before it do not read it.
      git('config', 'diff.renameLimit', 'zebra crossing')
      const hidden = scan()
      expect(hidden.status).toBe(2)
      expect(hidden.output).toMatch(
        /git diff-tree failed: \[redacted [0-9a-f]{12}\]/
      )
      expect(hidden.output).not.toMatch(/zebra/i)

      git('config', 'diff.renameLimit', 'plenty')
      const shown = scan()
      expect(shown.status).toBe(2)
      expect(shown.output).toContain('bad numeric config value')
    })

    it('reports what git said when git stops before it has read its input', () => {
      // More commit ids than a pipe holds. git diff-tree refuses its
      // configuration and exits without reading them, so the scan is
      // left writing to a closed pipe.
      const head = git('symbolic-ref', 'HEAD')
      const history = Array.from({ length: 2500 }, (_, n) =>
        [
          `commit ${head}`,
          `mark :${n + 1}`,
          'committer Test <test@example.org> 1700000000 +0000',
          'data 5',
          'empty',
          ...(n > 0 ? [`from :${n}`] : []),
          '',
        ].join('\n')
      ).join('\n')
      expect(run('git', ['fast-import', '--quiet'], history).status).toBe(0)
      git('config', 'diff.renameLimit', 'zebra crossing')

      const { status, output } = scan()
      expect(status).toBe(2)
      expect(output).toMatch(/git diff-tree failed: \[redacted [0-9a-f]{12}\]/)
      expect(output).not.toMatch(/zebra/i)
    })
  })
})
