#!/usr/bin/env node
// Leak scan: fails when anything a push would publish contains a term from a
// private denylist, or when a binary changed without being approved in
// assets.lock.json.
//
// It reads git objects and never the files on disk, so it checks what is
// committed and not the working copy. Git runs with GIT_NO_REPLACE_OBJECTS=1,
// so a local replace ref cannot show it another object than the one a push
// sends. For the commits it scans, it checks:
//   - each commit object: the message, the author and the committer
//   - each annotated tag object: its name, the tagger and the message
//   - each path a commit adds or changes, and each path in the tip tree.
//     A ref that points to a tree or a blob rather than a commit (a tag
//     made over git write-tree, say) is checked like a tip: the paths of
//     its tree, its blobs, and its binaries at the gate
//   - the whole content of the blobs those paths point to. The blob of a
//     symlink is its target. A binary is also read as text six ways:
//     latin1, UTF-8, and UTF-16 in both byte orders from an even and from
//     an odd offset. That finds plain-text metadata, such as the UTF-16
//     document information of a PDF, but not text inside compressed data
//   - the names of the refs being pushed
// Object ids, timestamps and signatures are left out, since they are not
// text and would only add chance matches. Only these signatures are left
// out: the gpgsig header of a commit, and the signature at the end of a
// tag's body, from the last line that starts one (also for a signed tag
// that a merge holds in its mergetag header). A tag's is left out only
// when it is what a signer writes: base64 lines and the matching END line,
// with nothing after it. Otherwise the whole body is read. Armor headers
// of PGP (Version: GnuPG v2) are read too. Any other block that looks like
// a signature is read as text, in a commit message too, even the copy of
// a signed tag's signature that git writes, commented out, into the
// message of a merge of that tag.
//
// The denylist is never committed. It comes from, in order:
//   1. the LEAK_DENYLIST environment variable (CI secret, one term per line)
//   2. the file in LEAK_DENYLIST_FILE. When it is set, the default file is
//      never read
//   3. ~/.config/leak-scan/denylist.txt
// Without a denylist, or with one that has no rules, the scan fails closed.
// It also fails closed on a denylist that is not valid UTF-8 (a NUL byte,
// the UTF-16 byte order mark that Windows PowerShell's > writes, or the
// single-byte accented letters of Latin-1 or cp1252), and on a rule
// that would flag every file: a plain term with no letter or digit (---, &,
// and) or a re: pattern that matches an empty text. Lines may end in \n,
// \r\n or \r.
//
// Denylist format: one term per line, # for comments. Plain terms match case
// insensitively. Between their words may come any amount of whitespace,
// line breaks included, and up to 16 other characters that are not letters
// or digits. So "acme corp" also matches "AcmeCorp", "acme-corp",
// "acme, corp", "acme -- corp" and a term wrapped across lines, even onto
// an indented line that starts with //, *, #, > or --. Inside a term, an
// apostrophe is optional and may be written any common way (' ‘ ’ ʼ ` ´ ′),
// escaped with a backslash or doubled, so "acme's" also matches "Acme’s",
// "Acme\'s", "Acme''s" and "Acmes". & and the word "and" stand
// for each other, and + for either: "smith & jones" also matches "Smith and
// Jones", "Smith&Jones" and "Smith + Jones", but not "Smith Jones". Other
// punctuation inside a word is matched as it is. Lines that start with re:
// are regular expressions (case insensitive; ^ and $ match at each line).
//
// Each text is compared four ways:
//   - as it is
//   - in NFKC form without zero-width and other invisible format
//     characters, so full-width letters and a zero-width space inside a
//     word do not hide a term
//   - decoded: the usual written forms of a space or line break turned
//     into a space, then the NFKC form. These are HTML entities (&nbsp;,
//     &#160;, &#xA0;), backslash escapes (\n, \r, \t, \u00a0, \u{20},
//     \xa0) and %20 in a URL. Other %XX escapes are decoded too, as UTF-8
//     (%26 for &, %27 or %E2%80%99 for an apostrophe). An escape that UTF-8
//     does not allow where it stands is left as it is, and the rest of its
//     run is still decoded. A + in a URL is a separator already.
//   - decoded with tags as gaps: the same, where each tag on one line
//     (<strong>, </p>, <br />) first becomes one character of the gap, so
//     "<p><strong>Acme</strong> Corp</p>" matches. It is a copy of its own
//     because a tag's attributes can hold a term that needs decoding
//     (alt="Acme &amp; Co"), which the plain decoded copy still finds. Over
//     1,000 invented two-word terms on node_modules (40,817 files), this
//     copy added 7 matches to the 1,363 the other copies found, all from
//     TypeScript generics such as Array<T>.
// Each reading of a binary is compared the same ways but without NFKC,
// which on binary data would only add chance matches. So XMP or other XML
// metadata that writes & as &amp;, in an element or in an attribute, is
// read the way it is meant.
// One function builds these copies for matching and for deciding what may
// be printed, so the two always agree.
//
// Reports name the rule number and the location only, never the matched
// text, because CI logs of a public repo are public. A path or ref name that
// itself matches a rule is shown as [redacted <hash>] instead, in findings
// and in what --approve-assets prints. Whether a location may be printed is
// decided by the same copies as a finding, so a path that holds a term in
// any form is redacted. Errors are
// fixed text: they name a rule by its number, never repeat an argument, and
// add what git printed only when no rule matches it.
//
// Usage:
//   node scripts/leak-scan.mjs --pre-push
//     What .husky/pre-push runs. Git writes one line per ref to the hook's
//     stdin: <local ref> <local sha> <remote ref> <remote sha>. The only
//     thing known to be on the push target is <remote sha>, which git read
//     from the target for this push. So an update is scanned from
//     <local sha> down to <remote sha>, and a new ref is scanned whole. A
//     deletion publishes nothing and is skipped. Tracking refs are not used:
//     they show what was last fetched from the fetch URL, and the push may
//     go elsewhere (a new URL, a pushurl, or a branch rewritten since).
//   node scripts/leak-scan.mjs --range A..B [--ref <name>]...
//     The commits in A..B, the tree of B and the ref names given (CI)
//   node scripts/leak-scan.mjs --history
//     Every object reachable from any ref, and every ref name
//   node scripts/leak-scan.mjs
//     HEAD and its whole history. It cannot know where the next push goes,
//     so like a new ref in --pre-push it takes nothing as public already.
//     The working copy is not scanned, so commit first.
//   node scripts/leak-scan.mjs --approve-assets
//     Brings assets.lock.json in line with the binaries in the index, and
//     prints each entry it adds, changes or removes, with the hash, so you
//     see exactly what you approve. Entries that did not change are left
//     alone. It needs the denylist too, to redact a path that matches.
//
// Binaries cannot be read like text, so each one needs a person's review,
// recorded with its SHA-256 in assets.lock.json. A binary is approved when
// its hash is in a reviewed lock: the lock of a tip being scanned, of HEAD,
// or of what the target has already (each remote sha in --pre-push, A in
// --range). The path does not matter, since the same bytes were reviewed,
// so an old tip from before the lock passes when its binaries were approved
// later. A binary that no reviewed lock lists is refused.
//   - In every mode, each binary in a tip tree must be approved. In
//     --history the tip is HEAD.
//   - With --pre-push, --range and no argument, so must each binary a
//     scanned commit adds or changes, unless that commit's own lock lists
//     it. A commit without a lock is older than the gate and is skipped.
//   - --history does not gate older binaries. History still holds images
//     from before the gate that went public long ago, and every commit since
//     was gated when it was pushed. They are still read as text.
//
// What it cannot catch:
//   - A push made with --no-verify or HUSKY=0, or from a clone where the
//     hooks were never installed. CI runs after the push, once it is
//     public, so it finds such a leak but cannot stop it. GitHub sends no
//     event for tags pushed more than three at a time, so CI sees those
//     only in the weekly --history run.
//   - Text inside compressed data (most images, PDF streams, zip-based
//     documents) or drawn in an image. That is why binaries need a review.
//   - Markup between the words of a term that is not read as a tag: a tag
//     broken across lines inside its attributes (as Prettier writes a JSX
//     element with its props on lines of their own), a tag whose
//     attributes hold > (onClick={() => go()}) or run past 256
//     characters, or a tag written escaped (\u003c/b\u003e, &lt;/b&gt;).
//     Also more than 16 tags between two words. Tags on lines of their
//     own, and a line break right after a tag's name, are read.
//   - Text on the base64 lines of what has the shape of a signature (at
//     the end of a tag, or in a gpgsig header), since base64 can spell
//     words: a single word, a term written without spaces (ZebraCrossing,
//     zebra/crossing, pike+perch), or words spread over several lines.
//   - A term written some other way: split inside a word ("zeb ra"),
//     spelled with look-alike letters from another script, encoded (base64,
//     hex, rot13) or escaped in a form not listed above, or built from parts
//     that are far apart.
//   - The contents of a submodule or of Git LFS objects, which are not in
//     this repository's objects. The paths are checked.
//   - A commit message in an encoding other than UTF-8 is read as UTF-8.
//   - A path is not checked again in the commit that deletes it. It was
//     checked where it was added, or was public already.
//   - Grafts (.git/info/grafts), the boundary of a shallow clone and
//     alternate object stores change what git walks or reads. The scan
//     trusts them as git does.
//   - All objects pass through one git cat-file buffer of at most 1 GiB.
//     Past that, as on a first push of a very large history, the scan
//     fails closed.
// What it may block that is not a new leak. Each of these fails closed:
//   - A very short term can match by chance in base64, hashes or binary
//     data.
//   - A merge of a signed tag whose message holds git's commented copy of
//     the tag's signature (git merge --no-edit writes one, and so does a
//     merge that opens no editor) can fail on a chance match in that
//     base64.
//   - Since a new ref is scanned whole, a term already in public history
//     fails the push of every new branch until that history is rewritten.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ASSETS_LOCK = 'assets.lock.json'
// Regular files, and symlinks, whose blob is the link target
const FILE_MODES = ['100644', '100755']
const BLOB_MODES = [...FILE_MODES, '120000']

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const option = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const options = (name) =>
  args.flatMap((arg, i) => (arg === name && args[i + 1] ? [args[i + 1]] : []))

// Stops the scan. The message is fixed text and short object ids only. The
// detail (what git printed, say) may hold anything, so it is shown only
// once the rules are loaded, and only if no rule matches it.
const fail = (message, detail) => {
  throw Object.assign(new Error(message), { expected: true, detail })
}
let redact

// Every git call reads objects as they are stored. A local replace ref
// (git replace) would show the scan another object in place of the one the
// push sends.
const GIT_ENV = { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' }

// Runs git and returns its output as a Buffer. Any failure stops the scan.
const git = (cmd, input = '') => {
  const result = spawnSync('git', cmd, {
    env: GIT_ENV,
    input,
    maxBuffer: 1024 ** 3,
  })
  // git can exit before it has read its input, for one when it refuses
  // its configuration. Writing the rest then fails with a broken pipe.
  // What git printed says more than that, so its own failure comes
  // first. A broken pipe from a git that reports success still stops
  // the scan: it did not read everything it was given.
  const gaveUpEarly =
    result.error?.code === 'EPIPE' &&
    typeof result.status === 'number' &&
    result.status !== 0
  if (result.error && !gaveUpEarly)
    fail(`git ${cmd[0]} could not run`, result.error.message)
  if (result.status !== 0)
    fail(`git ${cmd[0]} failed`, result.stderr.toString().trim())
  return result.stdout
}
const gitLines = (cmd, input) =>
  git(cmd, input).toString('utf8').split('\n').filter(Boolean)
const exists = (name) =>
  spawnSync('git', ['cat-file', '-e', name], { env: GIT_ENV, stdio: 'ignore' })
    .status === 0

const isZero = (sha) => /^0+$/.test(sha)
const isSha = (text) => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(text)
const short = (sha) => sha.slice(0, 10)

const NOT_UTF8 = 'the denylist is not UTF-8 text. Save it as UTF-8'

// What a file holds, or null when there is no such file. It is read at once:
// a file that is looked for first can be another one when it is read.
const readIfThere = (file) => {
  try {
    return readFileSync(file)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

const loadDenylist = () => {
  const file =
    process.env.LEAK_DENYLIST_FILE ??
    join(homedir(), '.config', 'leak-scan', 'denylist.txt')
  const bytes = process.env.LEAK_DENYLIST?.trim()
    ? Buffer.from(process.env.LEAK_DENYLIST, 'utf8')
    : readIfThere(file)
  if (!bytes) return null
  // UTF-16, which Windows PowerShell writes with >, has a NUL in every other
  // byte and starts with a byte order mark. Read as UTF-8, its rules would
  // match nothing.
  const utf16 =
    (bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (bytes[0] === 0xfe && bytes[1] === 0xff)
  if (utf16 || bytes.includes(0)) fail(NOT_UTF8)
  // Latin-1 or cp1252 writes an accented letter as one byte that is not
  // valid UTF-8. Replaced, the rule would match nothing. A UTF-8 byte order
  // mark needs no care: each line is trimmed, and trim() removes it.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return fail(NOT_UTF8)
  }
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Text in NFKC form, so full-width letters and other compatibility forms
// read as plain ones, and without zero-width and other invisible format
// characters
const normalise = (text) => text.normalize('NFKC').replace(/\p{Cf}/gu, '')

// What an entity or an escape stands for in the decoded copy of a text. A
// space, a line break or a control character becomes one space, so that
// line numbers stay right.
const decoded = (codePoint) => {
  if (!(codePoint <= 0x10ffff)) return ' '
  const char = String.fromCodePoint(codePoint)
  return /[\s\p{Cc}]/u.test(char) ? ' ' : char
}

// Named entities that stand for something other than a space. Any other
// name, even one an object has (&constructor;), reads as a space.
const ENTITIES = { amp: '&', apos: "'", lsquo: '‘', rsquo: '’', quot: '"' }
const entity = (name) => {
  const key = name.toLowerCase()
  return Object.hasOwn(ENTITIES, key) ? ENTITIES[key] : ' '
}

// An HTML, XML or JSX tag on one line: <strong>, </p>, <br />, <dc:creator>.
// It becomes one punctuation character, so it counts toward the 16 of the
// gap and a run of tags cannot join words that are far apart. Its parts are
// bounded and it cannot cross a line, so a failed try costs a few hundred
// steps at most.
const TAG = /<\/?[a-z][\w:.-]{0,63}(?:\s[^<>\n]{0,256})?>/gi

// The well-formed byte sequences of UTF-8 (RFC 3629) written as %XX
// escapes: a byte below %80, or a lead byte and the continuation bytes it
// allows. Overlong forms, surrogates and code points past U+10FFFF do not
// fit, so decodeURIComponent cannot fail on one.
const NEXT = '%[89ab][0-9a-f]'
const UTF8_SEQUENCE = [
  '%[0-7][0-9a-f]',
  `%(?:c[2-9a-f]|d[0-9a-f])${NEXT}`,
  `%(?:e0%[ab][0-9a-f]|e[1-9a-cef]${NEXT}|ed%[89][0-9a-f])${NEXT}`,
  `%(?:f0%(?:9[0-9a-f]|[ab][0-9a-f])|f[1-3]${NEXT}|f4%8[0-9a-f])${NEXT}${NEXT}`,
].join('|')

// A %XX escape, or a sequence of them that is UTF-8 (%E2%80%99 is ’). Each
// alternative starts with % and a fixed set of characters and has a
// bounded length, so a failed try costs a few steps.
const PERCENT = new RegExp(`(${UTF8_SEQUENCE})|%[0-9a-f]{2}`, 'gi')

// A UTF-8 sequence is decoded, and an escape outside one, a byte that UTF-8
// does not allow there, is left as it is. So a run of escapes that is not
// valid UTF-8 as a whole still has its valid parts decoded.
const percent = (escaped, sequence) =>
  sequence ? decoded(decodeURIComponent(sequence).codePointAt(0)) : escaped

// The text with the written forms of a space or line break turned into a
// space (see the header). Each pattern starts with one fixed character and
// has only bounded parts after it, so a failed try costs a few steps and
// the whole text takes one pass. An escape takes one backslash: in a run of
// them, the others stay as punctuation, which the gap between words allows.
// With tags, each tag first becomes one punctuation character. That is a
// copy of its own, since a tag's attributes can hold a term that needs
// decoding (alt="Acme &amp; Co"), which the tag would take with it.
const decode = (text, tags = false) =>
  (tags ? text.replace(TAG, '/') : text)
    .replace(
      /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,31}));/gi,
      (_, decimal, hex, name) =>
        decimal
          ? decoded(Number(decimal))
          : hex
            ? decoded(parseInt(hex, 16))
            : entity(name)
    )
    .replace(
      /\\(?:u\{([0-9a-f]{1,6})\}|u([0-9a-f]{4})|x([0-9a-f]{2})|[nrtfv0])/gi,
      (_, braces, unicode, byte) => {
        const hex = braces ?? unicode ?? byte
        return hex ? decoded(parseInt(hex, 16)) : ' '
      }
    )
    .replace(PERCENT, percent)

// The texts the rules are tried on (see the header): the text as it is,
// then for text its NFKC form, decoded, and decoded with tags as gaps, and
// for a reading of a binary the same without NFKC. A copy that is the same
// as one before it is left out.
const copiesOf = (text, { nfkc }) => {
  const form = nfkc ? normalise : (copy) => copy
  const copies = [text, form(text), form(decode(text))]
  if (text.includes('<')) copies.push(form(decode(text, true)))
  return [...new Set(copies)]
}

// Between the words of a plain term: any whitespace, and up to 16 other
// characters that are not letters or digits. Each repeat starts with one of
// those characters, so a run of whitespace can be split only one way and a
// failed match cannot backtrack badly.
const GAP = '\\s*(?:[^\\p{L}\\p{N}\\s]\\s*){0,16}'

// & and the word "and" in a term, written either way or as +
const AND = '(?:&|\\+|and)'

// The ways an apostrophe is written: ' and the curly ones, the modifier
// letter, the grave and acute accents, and the prime
const APOSTROPHE = `[${String.fromCodePoint(0x27, 0x2018, 0x2019, 0x2bc, 0x60, 0xb4, 0x2032)}]`

// An apostrophe in a term: left out, written any of those ways, escaped
// with a backslash (Heron\'s) or doubled as SQL does (Heron''s)
const OPTIONAL_APOSTROPHE = `(?:\\\\?${APOSTROPHE}){0,2}`

// A plain term as a pattern (see the header)
const plainTerm = (line, number) => {
  const tokens = normalise(line)
    .split(/[\s\-_./]+/)
    .flatMap((word) => word.split(/(&)/))
    .filter(Boolean)
  const isAnd = (token) => token === '&' || token.toLowerCase() === 'and'
  // Without a letter or digit (---, &, ', and) the pattern is empty or
  // nearly so, and would flag every file
  if (!tokens.some((token) => !isAnd(token) && /[\p{L}\p{N}]/u.test(token)))
    fail(`rule #${number} has no letters or digits`)
  return tokens
    .map((token) =>
      isAnd(token)
        ? AND
        : escape(token).replace(
            new RegExp(APOSTROPHE, 'gu'),
            OPTIONAL_APOSTROPHE
          )
    )
    .join(GAP)
}

// A pattern from the secret, compiled. The error JavaScript throws would
// quote it, so it is replaced by the rule's number.
const compile = (source, flags, number) => {
  try {
    return new RegExp(source, flags)
  } catch {
    return fail(`rule #${number} is not a valid regular expression`)
  }
}

const compileRules = (text) =>
  text
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line, i) => {
      if (!line.startsWith('re:')) return compile(plainTerm(line, i + 1), 'iu')
      // Texts are tested whole, so m keeps ^ and $ matching at each line
      const rule = compile(line.slice(3), 'im', i + 1)
      if (rule.test('')) fail(`rule #${i + 1} matches an empty text`)
      return rule
    })

const lineOf = (text, index) => text.slice(0, index).split('\n').length

const isBinary = (buf) => buf.subarray(0, 8000).includes(0)

// The ways a binary is read as text: latin1, UTF-8, and UTF-16 in both byte
// orders, from an even and from an odd offset
const binaryTexts = (buf) => {
  const texts = [buf.toString('latin1'), buf.toString('utf8')]
  for (const offset of [0, 1]) {
    const pairs = buf.subarray(offset, offset + ((buf.length - offset) & ~1))
    texts.push(
      pairs.toString('utf16le'),
      Buffer.from(pairs).swap16().toString('utf16le')
    )
  }
  return texts
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

// Reads objects through one git cat-file --batch. Each one comes back as a
// header, <id> <type> <size>, and then exactly <size> bytes, so nothing an
// object holds can pass for a separator. A name git cannot find comes back
// with the type "missing".
const readObjects = (names) => {
  if (!names.length) return []
  const out = git(['cat-file', '--batch'], `${names.join('\n')}\n`)
  let at = 0
  return names.map((name) => {
    const eol = out.indexOf(10, at)
    const [id, type, size] = out.toString('latin1', at, eol).split(' ')
    at = eol + 1
    if (type === 'missing') return { name, type }
    const body = out.subarray(at, at + Number(size))
    at += Number(size) + 1
    return { name, id, type, body }
  })
}

// The commits that revs point to, once each. A rev that is not here, or not
// a commit, is left out.
const commitsOf = (revs) => [
  ...new Set(
    readObjects(revs.map((rev) => `${rev}^{commit}`))
      .filter(({ type }) => type === 'commit')
      .map(({ id }) => id)
  ),
]

// Header lines of a commit or tag that hold an object id. One is left
// out only when its value is exactly an object id; anything else on it
// is text git would show.
const OBJECT_ID_HEADERS = ['tree', 'parent', 'object']

// Header lines that hold a signature. A commit keeps its signature in
// gpgsig. Its value is left out only when it has the shape of a
// signature, as the end of a tag is. The message of a commit is read
// whole, even the commented copy of a signed tag's signature that git
// writes into the message of a merge of that tag (see the header).
const SIGNATURE_HEADERS = ['gpgsig', 'gpgsig-sha256']

// The lines git starts a signature with
const SIGNATURE_STARTS = [
  '-----BEGIN PGP SIGNATURE-----',
  '-----BEGIN PGP MESSAGE-----',
  '-----BEGIN SSH SIGNATURE-----',
  '-----BEGIN SIGNED MESSAGE-----',
]

// What a signer writes between the start and the END line: base64, the
// =XXXX checksum of PGP and empty lines, after any armor headers of PGP
// (Version: GnuPG v2). See git's gitformat-signature documentation.
const BASE64_LINE = /^=?[A-Za-z0-9+/]*={0,2}$/
const ARMOR_HEADER = /^[A-Za-z][A-Za-z0-9-]*: /

// The body of a tag without its signature. Git appends the signature to
// the body and takes the last line that starts one as its start. That
// block is left out only when it is what a signer writes: the start line,
// armor headers, base64 lines, the matching END line and nothing after it.
// Anything else there is text git would show, so the body is read whole.
// The armor headers are read too. A block earlier in the body is text.
// lastIndexOf and one look at each line keep it to one pass.
const withoutTagSignature = (body) => {
  let start = -1
  for (const marker of SIGNATURE_STARTS) {
    const after = body.lastIndexOf(`\n${marker}`)
    if (after !== -1) start = Math.max(start, after + 1)
    else if (body.startsWith(marker)) start = Math.max(start, 0)
  }
  if (start === -1) return body
  const lines = body.slice(start).trimEnd().split(/\r?\n/)
  const [first] = lines
  const last = lines.length - 1
  if (!SIGNATURE_STARTS.includes(first)) return body
  if (last < 2 || lines[last] !== first.replace('BEGIN', 'END')) return body
  let i = 1
  while (i < last && ARMOR_HEADER.test(lines[i])) i++
  for (let line = i; line < last; line++)
    if (!BASE64_LINE.test(lines[line])) return body
  return [body.slice(0, start), ...lines.slice(1, i)].join('\n')
}

const withoutTime = (line) => line.replace(/ \d+ [+-]\d{4}$/, '')

// The parts of a commit or tag object that a person wrote: names, emails,
// the tag name and the message. A tag loses the signature at its end. A
// merge of a signed tag holds that tag in its mergetag header, which is
// read the same way.
const writtenParts = (raw, type) => {
  const end = raw.indexOf('\n\n')
  const headers = end === -1 ? raw : raw.slice(0, end)
  const message = end === -1 ? '' : raw.slice(end + 2)
  const kept = []
  // A header whose value runs on over the lines that follow
  let mergetag = null
  let signature = null
  const closeHeld = () => {
    if (mergetag) kept.push(writtenParts(mergetag.join('\n'), 'tag'))
    if (signature) kept.push(withoutTagSignature(signature.join('\n')))
    mergetag = null
    signature = null
  }
  for (const line of headers.split('\n')) {
    // A line that starts with a space continues the header above it
    if (line.startsWith(' ')) {
      if (mergetag) mergetag.push(line.slice(1))
      else if (signature) signature.push(line.slice(1))
      else kept.push(withoutTime(line))
      continue
    }
    closeHeld()
    const key = line.split(' ')[0]
    const value = line.slice(key.length + 1)
    if (key === 'mergetag') mergetag = [value]
    else if (SIGNATURE_HEADERS.includes(key)) signature = [value]
    else if (!(OBJECT_ID_HEADERS.includes(key) && isSha(value)))
      kept.push(withoutTime(line))
  }
  closeHeld()
  const body = type === 'tag' ? withoutTagSignature(message) : message
  return `${kept.join('\n')}\n\n${body}`
}

// What to scan: the commits reachable from positives and not from
// negatives, the trees of the tips and the names of the refs
const fromPrePush = () => {
  const target = { positives: [], negatives: [], tips: [], refs: [] }
  for (const line of readFileSync(0, 'utf8').split('\n')) {
    if (!line.trim()) continue
    // A local ref can hold spaces (main@{1 minute ago}) and the other three
    // fields cannot, so they are taken from the right
    const fields = line.trimEnd().split(' ')
    const [localSha, remoteRef, remoteSha] = fields.slice(-3)
    if (fields.length < 4 || !isSha(localSha) || !isSha(remoteSha))
      fail('unexpected line on stdin')
    // A deletion publishes nothing
    if (isZero(localSha)) continue
    target.positives.push(localSha)
    target.tips.push(localSha)
    target.refs.push(remoteRef)
    // What the target has already is public. After a forced push from
    // elsewhere it may be missing here, and then more is scanned, not less.
    if (!isZero(remoteSha) && exists(remoteSha))
      target.negatives.push(remoteSha)
  }
  return { ...target, gate: true }
}

const fromRange = () => {
  const [base, tip, ...rest] = (option('--range') ?? '').split('..')
  if (!base || !tip || rest.length) fail('--range needs A..B')
  // A rev can be a ref name, which may hold a term, so it is not repeated
  if (!exists(`${base}^{commit}`))
    fail('A in --range A..B is not a commit here')
  if (!exists(`${tip}^{commit}`)) fail('B in --range A..B is not a commit here')
  return {
    positives: [tip],
    negatives: [base],
    tips: [tip],
    refs: options('--ref'),
    gate: true,
  }
}

const fromHistory = () => {
  const refs = gitLines(['for-each-ref', '--format=%(refname)'])
  return {
    positives: ['--all'],
    negatives: [],
    tips: ['HEAD'],
    // A ref to a tree or a blob has no commit for the walk to find, so it
    // is listed like a tip. Refs to commits are walked.
    looseTips: refs,
    refs,
    gate: false,
  }
}

const manual = () => ({
  positives: ['HEAD'],
  negatives: [],
  tips: ['HEAD'],
  refs: [],
  gate: true,
})

// A lock maps each path to the SHA-256 of its content. Anything else fails
// closed, with a message that does not repeat what the file holds.
const parseLock = (text, where) => {
  let lock
  try {
    lock = JSON.parse(text)
  } catch {
    lock = undefined
  }
  const valid =
    lock !== null &&
    typeof lock === 'object' &&
    !Array.isArray(lock) &&
    Object.values(lock).every(
      (hash) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)
    )
  if (!valid) fail(`${where} is not a valid ${ASSETS_LOCK}`)
  return lock
}

const approveAssets = (safe) => {
  const entries = git(['ls-files', '-s', '-z'])
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf('\t')
      const [mode, id] = entry.slice(0, tab).split(' ')
      return { mode, id, path: entry.slice(tab + 1) }
    })
    .filter(({ mode }) => FILE_MODES.includes(mode))
  const blobs = readObjects(entries.map(({ id }) => id))
  // Paths are keys, and a file may be named __proto__ or constructor, so
  // the map has no prototype and every lookup is of its own keys
  const lock = Object.create(null)
  entries.forEach(({ path }, i) => {
    if (isBinary(blobs[i].body)) lock[path] = sha256(blobs[i].body)
  })
  const held = readIfThere(ASSETS_LOCK)
  const before = held ? parseLock(held.toString('utf8'), ASSETS_LOCK) : {}
  const changes = []
  for (const [path, hash] of Object.entries(lock))
    if (!Object.hasOwn(before, path))
      changes.push(`added ${safe(path)} ${hash}`)
    else if (before[path] !== hash)
      changes.push(`changed ${safe(path)} ${before[path]} -> ${hash}`)
  for (const [path, hash] of Object.entries(before))
    if (!Object.hasOwn(lock, path))
      changes.push(`removed ${safe(path)} ${hash}`)
  if (!changes.length) {
    console.log(`leak-scan: no changes to ${ASSETS_LOCK}`)
    return
  }
  const sorted = Object.fromEntries(Object.entries(lock).sort())
  writeFileSync(ASSETS_LOCK, `${JSON.stringify(sorted, null, 2)}\n`)
  console.log(
    `leak-scan: ${changes.length} change(s) to ${ASSETS_LOCK}. Check each binary before you commit it:`
  )
  for (const change of changes) console.log(`  ${change}`)
}

const main = () => {
  process.chdir(git(['rev-parse', '--show-toplevel']).toString('utf8').trim())

  const denylist = loadDenylist()
  // Without a list a fork has nothing to look for. The hook says that it is
  // one. Everywhere else a scan without a list fails
  if (!denylist && process.env.LEAK_SCAN_OPTIONAL === '1') {
    console.warn(
      'leak-scan: no denylist on this machine, so nothing was checked'
    )
    return
  }
  if (!denylist) {
    console.error(
      'leak-scan: no denylist found (LEAK_DENYLIST, LEAK_DENYLIST_FILE or ~/.config/leak-scan/denylist.txt). Failing closed.'
    )
    process.exit(2)
  }
  const rules = compileRules(denylist)
  // A denylist of comments only would pass everything
  if (!rules.length) fail('the denylist has no rules')
  const findings = []
  // The rules that match a text, each with the line of its first match.
  // This one function decides both what is a finding and, through safe(),
  // what may be printed, so the two cannot disagree.
  const matches = (text, { nfkc = true } = {}) => {
    const texts = copiesOf(text, { nfkc })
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
  redact = safe
  const report = (rule, where) =>
    findings.push(`rule #${rule + 1} in ${safe(where)}`)
  const check = (text, where) => {
    for (const { rule } of matches(text)) report(rule, where)
  }

  if (flag('--approve-assets')) return approveAssets(safe)

  const target = flag('--pre-push')
    ? fromPrePush()
    : flag('--range')
      ? fromRange()
      : flag('--history')
        ? fromHistory()
        : manual()
  const walk = [...target.positives, '--not', ...target.negatives]
  // The tips, past any tags. Most are commits. A ref can also point to a
  // tree or a blob (a tag made over git write-tree, say), which has no
  // commit to walk, so it is checked here like a tip.
  const looseTips = target.looseTips ?? []
  const peeled = readObjects(
    [...target.tips, ...looseTips].map((rev) => `${rev}^{}`)
  )
  const idsOf = (type, objects = peeled) => [
    ...new Set(objects.filter((o) => o.type === type).map(({ id }) => id)),
  ]
  const tips = idsOf('commit', peeled.slice(0, target.tips.length))
  const tipTrees = idsOf('tree')
  const tipBlobs = idsOf('blob')

  for (const ref of target.refs) check(ref, `ref ${safe(ref)}`)

  // The paths each commit adds or changes. A merge is compared with each of
  // its parents, so whatever it brings in is listed.
  const commits = target.positives.length ? gitLines(['rev-list', ...walk]) : []
  const origins = new Map() // blob id -> the path, and where it was seen
  const added = [] // the regular files that the commits add or change
  const paths = new Set()
  const checkPath = (path, place) => {
    if (paths.has(path)) return
    paths.add(path)
    check(path, `path ${safe(path)} in ${place}`)
  }
  const diff = commits.length
    ? git(
        [
          'diff-tree',
          '--stdin',
          '-r',
          '-m',
          '--root',
          '--raw',
          '-z',
          '--no-abbrev',
          '--no-renames',
        ],
        `${commits.join('\n')}\n`
      )
    : Buffer.alloc(0)
  const tokens = diff.toString('utf8').split('\0')
  let commit = ''
  for (let i = 0; i < tokens.length; i++) {
    if (!tokens[i]) continue
    // A commit id, then one entry per change:
    // :<old mode> <new mode> <old id> <new id> <status>, then the path
    if (!tokens[i].startsWith(':')) {
      commit = tokens[i].trim()
      continue
    }
    const [, mode, , id] = tokens[i].slice(1).split(' ')
    const path = tokens[++i]
    // A deleted path was public already, or is checked where it was added
    if (isZero(mode)) continue
    const place = `commit ${short(commit)}`
    checkPath(path, place)
    if (BLOB_MODES.includes(mode) && !origins.has(id))
      origins.set(id, { path, place })
    if (FILE_MODES.includes(mode)) added.push({ commit, path, id })
  }

  // The tip trees, whole, so that a term added to the denylist later is
  // found in files that did not change
  const tipFiles = []
  const tipPlaces = [
    ...tips.map((id) => ({ id, place: `commit ${short(id)}` })),
    ...tipTrees.map((id) => ({ id, place: `tree ${short(id)}` })),
  ]
  for (const { id: tip, place } of tipPlaces) {
    const tree = git(['ls-tree', '-r', '-z', '--full-tree', tip])
    for (const entry of tree.toString('utf8').split('\0')) {
      if (!entry) continue
      const tab = entry.indexOf('\t')
      const [mode, , id] = entry.slice(0, tab).split(' ')
      const path = entry.slice(tab + 1)
      checkPath(path, place)
      if (BLOB_MODES.includes(mode) && !origins.has(id))
        origins.set(id, { path, place })
      if (FILE_MODES.includes(mode)) tipFiles.push({ place, path, id })
    }
  }

  // Every object the push would send, and the blobs of the tip trees
  const ids = new Set(
    target.positives.length
      ? gitLines(['rev-list', '--objects', '--no-object-names', ...walk])
      : []
  )
  for (const id of [...origins.keys(), ...tipBlobs]) ids.add(id)
  const binaries = new Map() // blob id -> sha256 of its content
  let blobs = 0
  for (const { name, id, type, body } of readObjects([...ids])) {
    if (type === 'missing') fail(`object ${short(name)} is missing`)
    if (type === 'commit' || type === 'tag')
      check(writtenParts(body.toString('utf8'), type), `${type} ${short(id)}`)
    if (type !== 'blob') continue
    blobs++
    const origin = origins.get(id)
    const where = (line) =>
      origin
        ? `${safe(origin.path)}${line ? `:${line}` : ''} in ${origin.place}`
        : `blob ${short(id)}`
    if (isBinary(body)) {
      binaries.set(id, sha256(body))
      // Binary data is not text, and NFKC would only add chance matches.
      // Decoding stays: XML metadata has to write & as &amp;.
      for (const text of binaryTexts(body))
        for (const { rule } of matches(text, { nfkc: false }))
          report(rule, where())
    } else {
      for (const { rule, line } of matches(body.toString('utf8')))
        report(rule, where(line))
    }
  }

  // The binary gate (see the header). The reviewed locks are those of the
  // tips, of HEAD and of what the target has already.
  const gated = target.gate ? added.filter(({ id }) => binaries.has(id)) : []
  const reviewed = [
    ...new Set([
      ...tips,
      ...tipTrees,
      ...commitsOf(['HEAD', ...target.negatives]),
    ]),
  ]
  const lockNames = [
    ...new Set([...reviewed, ...gated.map(({ commit }) => commit)]),
  ]
  const locks = new Map(
    readObjects(lockNames.map((name) => `${name}:${ASSETS_LOCK}`)).map(
      ({ type, body }, i) => [
        lockNames[i],
        type === 'blob'
          ? parseLock(
              body.toString('utf8'),
              `the lock in ${short(lockNames[i])}`
            )
          : null,
      ]
    )
  )
  const approved = new Set(
    reviewed.flatMap((commit) => Object.values(locks.get(commit) ?? {}))
  )
  const approve = (what, id, own = {}) => {
    const hash = binaries.get(id)
    if (!approved.has(hash) && !Object.values(own).includes(hash))
      findings.push(
        `unapproved binary ${what} (review it, then run pnpm leak-scan --approve-assets)`
      )
  }
  const atTips = new Set()
  for (const { place, path, id } of tipFiles) {
    if (!binaries.has(id)) continue
    atTips.add(`${path}\0${id}`)
    approve(`${safe(path)} at ${place}`, id)
  }
  for (const id of tipBlobs)
    if (binaries.has(id)) approve(`blob ${short(id)}`, id)
  for (const { commit, path, id } of gated) {
    const own = locks.get(commit)
    // Checked at the tip already, or older than the gate
    if (atTips.has(`${path}\0${id}`) || own === null) continue
    approve(`${safe(path)} in commit ${short(commit)}`, id, own)
  }

  const unique = [...new Set(findings)]
  if (unique.length) {
    console.error(`leak-scan: ${unique.length} finding(s)`)
    for (const finding of unique) console.error(`  ${finding}`)
    process.exit(1)
  }
  console.log(
    `leak-scan: clean (${commits.length} commits, ${blobs} blobs, ${paths.size} paths, ${rules.length} rules)`
  )
}

try {
  main()
} catch (error) {
  // Only the fixed messages of fail() are printed as they are. Any other
  // text could quote a rule, a term or a git argument that holds one.
  const message = error.expected ? error.message : 'unexpected error'
  const detail = error.expected ? error.detail : error.message
  const shown = detail && redact ? `: ${redact(String(detail).trim())}` : ''
  console.error(`leak-scan: ${message}${shown}. Failing closed.`)
  process.exit(2)
}
