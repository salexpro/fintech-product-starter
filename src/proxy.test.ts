import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'

import { SESSION_COOKIE_NAMES } from '~lib/auth/session-cookie'

import { config, proxy } from './proxy'

const visit = (path: string, cookie?: string) =>
  proxy(
    new NextRequest(`https://acme.example.org${path}`, {
      headers: cookie ? { cookie } : undefined,
    })
  )

describe('proxy', () => {
  it('covers the product and the ops console, and nothing else', () => {
    expect(config.matcher).toEqual(['/app/:path*', '/ops/:path*'])
  })

  it('sends a visitor without a session cookie to sign-in, with the way back', () => {
    const response = visit('/app/settings/security')
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(
      'https://acme.example.org/sign-in?next=%2Fapp%2Fsettings%2Fsecurity'
    )
  })

  it('drops the query string, which could carry anything', () => {
    const response = visit('/ops/users?next=https://attacker.example.org')
    expect(response.headers.get('location')).toBe(
      'https://acme.example.org/sign-in?next=%2Fops%2Fusers'
    )
  })

  it.each(SESSION_COOKIE_NAMES)('lets a visitor with %s through', (name) => {
    const response = visit('/app', `${name}=anything`)
    expect(response.headers.get('location')).toBeNull()
    expect(response.headers.get('x-middleware-next')).toBe('1')
  })

  it('is not fooled by another cookie', () => {
    expect(visit('/app', 'theme=dark').status).toBe(307)
  })

  it('adds no headers of its own on the way through', () => {
    const response = visit('/app', `${SESSION_COOKIE_NAMES[1]}=anything`)
    expect([...response.headers.keys()]).toEqual(['x-middleware-next'])
  })
})
