import { describe, expect, it } from 'vitest'

import { checkWebhookUrl, maskedWebhookUrl } from './webhook-url'

describe('checkWebhookUrl', () => {
  it.each([
    ['https://hooks.example.org/in', 'https://hooks.example.org/in'],
    ['https://hooks.example.org', 'https://hooks.example.org/'],
    ['  https://hooks.example.org/in  ', 'https://hooks.example.org/in'],
    ['HTTPS://Hooks.Example.org/In?a=1', 'https://hooks.example.org/In?a=1'],
    ['https://hooks.example.org:8443/in', 'https://hooks.example.org:8443/in'],
  ])('takes %j', (text, url) => {
    expect(checkWebhookUrl(text)).toEqual({ ok: true, url })
  })

  it.each([
    ['http://hooks.example.org/in', 'NOT_HTTPS'],
    ['ftp://hooks.example.org/in', 'NOT_HTTPS'],
    ['file:///etc/hosts', 'NOT_HTTPS'],
    ['hooks.example.org/in', 'NOT_A_URL'],
    ['', 'NOT_A_URL'],
    ['https://', 'NOT_A_URL'],
    ['https://user@hooks.example.org/in', 'HAS_CREDENTIALS'],
    ['https://user:pass@hooks.example.org/in', 'HAS_CREDENTIALS'],
    ['https://:pass@hooks.example.org/in', 'HAS_CREDENTIALS'],
    ['https://hooks.example.org/in#part', 'HAS_FRAGMENT'],
    [`https://hooks.example.org/${'a'.repeat(2_000)}`, 'TOO_LONG'],
  ])('refuses %j as %s', (text, reason) => {
    expect(checkWebhookUrl(text)).toMatchObject({ ok: false, reason })
  })
})

describe('maskedWebhookUrl', () => {
  it.each([
    ['https://hooks.example.org/in?token=abc', 'https://hooks.example.org/…'],
    ['https://hooks.example.org/a/b', 'https://hooks.example.org/…'],
    ['https://hooks.example.org/?token=abc', 'https://hooks.example.org/…'],
    ['https://hooks.example.org:8443/in', 'https://hooks.example.org:8443/…'],
    ['https://hooks.example.org/', 'https://hooks.example.org/'],
  ])('shows %j as %j', (url, shown) => {
    expect(maskedWebhookUrl(url)).toBe(shown)
  })
})
