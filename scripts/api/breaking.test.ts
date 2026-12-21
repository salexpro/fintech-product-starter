import { describe, expect, it } from 'vitest'

import { judge, keyOf, parseFindings, summarise } from './breaking.mjs'

// What the breaking-change check does with the changes oasdiff names.
// The comparison itself runs in Docker, in CI and by hand.

const removed = {
  id: 'api-path-removed-without-deprecation',
  text: 'API path removed without deprecation',
  level: 3,
  operation: 'GET',
  path: '/api/v1/notes',
  section: 'paths',
  fingerprint: '0123456789ab',
}
const maybe = {
  ...removed,
  id: 'response-property-enum-value-added',
  level: 2,
  fingerprint: 'ba9876543210',
}
const line = `${keyOf(removed)}: Nobody called it: /api/v2/notes replaces it.`

describe('judge', () => {
  it('fails an error that is not declared, and only shows a warning', () => {
    const result = judge([removed, maybe], '# Nothing yet\n', '')
    expect(result.undeclared).toEqual([removed])
    expect(result.warnings).toEqual([maybe])
  })

  it('lets a declared error pass, with its reason', () => {
    const result = judge([removed], `# A comment\n\n${line}\n`, '')
    expect(result.undeclared).toEqual([])
    expect(result.unused).toEqual([])
    expect(result.declared).toEqual([
      {
        finding: removed,
        reason: 'Nobody called it: /api/v2/notes replaces it.',
      },
    ])
  })

  it.each(['', ':', ': ', ': <why>'])(
    'asks for a reason, and "%s" is none',
    (ending) => {
      const result = judge([removed], `${keyOf(removed)}${ending}`, '')
      expect(result.undeclared).toEqual([removed])
    }
  )

  it('does not count a line that the base already has', () => {
    const result = judge([removed], line, line)
    expect(result.undeclared).toEqual([removed])
    expect(result.unused).toEqual([])
  })

  it('declares one change, not another of the same kind', () => {
    const other = { ...removed, fingerprint: 'ffffffffffff' }
    expect(judge([removed, other], line, '').undeclared).toEqual([other])
  })

  it('does not take a line whose words name another route', () => {
    const lying = line.replace('/api/v1/notes', '/api/v1/other')
    const result = judge([removed], lying, '')
    expect(result.undeclared).toEqual([removed])
    expect(result.unused).toHaveLength(1)
  })

  it('names a new line for a change the branch does not make', () => {
    expect(judge([], line, '').unused).toHaveLength(1)
    expect(judge([], line, line).unused).toEqual([])
  })
})

describe('summarise', () => {
  it('says once what is true of many responses', () => {
    const at = (status: string, value: string) => ({
      ...maybe,
      text: `added the new \`${value}\` enum value to the \`code\` response property for the response status \`${status}\``,
    })
    const short = summarise([
      at('401', 'NOTE_LOCKED'),
      at('429', 'NOTE_LOCKED'),
      at('401', 'NOTE_GONE'),
    ])
    expect(short.map(({ said, more }) => [said, more])).toEqual([
      [
        'added the new `NOTE_LOCKED` enum value to the `code` response property',
        1,
      ],
      [
        'added the new `NOTE_GONE` enum value to the `code` response property',
        0,
      ],
    ])
  })
})

describe('parseFindings', () => {
  it('reads the list oasdiff prints', () => {
    expect(parseFindings(JSON.stringify([removed]))).toEqual([removed])
    expect(parseFindings('[]')).toEqual([])
  })

  it.each([
    '',
    'null',
    '{"changes":[]}',
    '[{"id":"a","text":"b","level":"error","fingerprint":"c"}]',
  ])('refuses output it does not know: %s', (output) => {
    expect(() => parseFindings(output)).toThrow()
  })
})
