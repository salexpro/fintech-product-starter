import { describe, expect, it } from 'vitest'

import { pasteRefusalMessage } from './paste-refusal'

describe('pasteRefusalMessage', () => {
  it('says that nothing was pasted, and why, for every refusal', () => {
    for (const reason of ['ambiguous', 'invalid', 'partial'] as const) {
      expect(pasteRefusalMessage(reason, '1,000')).toMatch(
        /^Nothing was pasted: .+\.$/
      )
    }
  })

  it('quotes a short paste back, and never a long one', () => {
    expect(pasteRefusalMessage('ambiguous', '1,234')).toContain('1,234')
    const long = '1,234 and some more text pasted by mistake'
    expect(pasteRefusalMessage('ambiguous', long)).not.toContain(long)
    expect(pasteRefusalMessage('ambiguous', long)).toContain('that could be')
  })
})
