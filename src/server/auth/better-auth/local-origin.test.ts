import { describe, expect, it } from 'vitest'

import { localOriginOf } from './local-origin'

const sentTo = (url: string) => localOriginOf(new Request(url))

describe('localOriginOf', () => {
  it('gives the origin of a request sent to this machine', () => {
    expect(sentTo('http://localhost:3001/api/auth/sign-in/email')).toEqual([
      'http://localhost:3001',
    ])
    expect(sentTo('http://127.0.0.1:4000/')).toEqual(['http://127.0.0.1:4000'])
    expect(sentTo('http://[::1]:3000/')).toEqual(['http://[::1]:3000'])
  })

  it('gives nothing for any other host', () => {
    expect(sentTo('https://app.example.org/api/auth/session')).toEqual([])
    // A name that only starts like a local one
    expect(sentTo('http://localhost.example.org/')).toEqual([])
    expect(sentTo('http://192.168.1.20:3000/')).toEqual([])
  })

  it('gives nothing without a request', () => {
    expect(localOriginOf(undefined)).toEqual([])
  })
})
