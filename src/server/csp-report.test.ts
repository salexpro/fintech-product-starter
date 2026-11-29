import { describe, expect, it } from 'vitest'

import { parseCspReports } from './csp-report'

describe('parseCspReports', () => {
  it('reads a report-uri body and strips URLs to origin and path', () => {
    expect(
      parseCspReports({
        'csp-report': {
          'document-uri': 'https://site.example/pricing?token=secret',
          'effective-directive': 'script-src-elem',
          'blocked-uri': 'https://cdn.example/x.js?key=secret',
          disposition: 'report',
        },
      })
    ).toEqual([
      {
        directive: 'script-src-elem',
        blocked: 'https://cdn.example',
        page: '/pricing',
        disposition: 'report',
      },
    ])
  })

  it('reads a Reporting API batch and skips other report types', () => {
    const reports = parseCspReports([
      {
        type: 'csp-violation',
        body: {
          documentURL: 'https://site.example/',
          effectiveDirective: 'style-src-attr',
          blockedURL: 'inline',
          disposition: 'report',
        },
      },
      { type: 'deprecation', body: { id: 'x' } },
    ])
    expect(reports).toEqual([
      {
        directive: 'style-src-attr',
        blocked: 'inline',
        page: '/',
        disposition: 'report',
      },
    ])
  })

  it('caps a batch at 10 and ignores anything else', () => {
    const entry = { type: 'csp-violation', body: {} }
    expect(parseCspReports(Array(50).fill(entry))).toHaveLength(10)
    expect(parseCspReports('nonsense')).toEqual([])
    expect(parseCspReports({ other: 1 })).toEqual([])
  })
})
