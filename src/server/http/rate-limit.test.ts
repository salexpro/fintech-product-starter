import { describe, expect, it } from 'vitest'

import { clientAddressKey, UNKNOWN_ADDRESS } from './rate-limit'

const key = (headers: Record<string, string>) =>
  clientAddressKey(new Headers(headers))

describe('clientAddressKey', () => {
  it('takes the address the platform puts in x-forwarded-for', () => {
    expect(key({ 'x-forwarded-for': '203.0.113.7' })).toBe('203.0.113.7')
    // Behind another proxy, the first entry is the client
    expect(key({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })).toBe(
      '203.0.113.7'
    )
    expect(key({ 'x-real-ip': '198.51.100.4' })).toBe('198.51.100.4')
  })

  it('counts an IPv6 address by its first 64 bits', () => {
    const block = '2001:db8:aa:bb::/64'
    expect(key({ 'x-forwarded-for': '2001:db8:aa:bb::1' })).toBe(block)
    expect(key({ 'x-forwarded-for': '2001:0DB8:00aa:00bb:1:2:3:4' })).toBe(
      block
    )
    expect(key({ 'x-forwarded-for': '2001:db8:aa:bb:ffff::9' })).toBe(block)
    expect(key({ 'x-forwarded-for': '2001:db8:aa:bc::1' })).not.toBe(block)
    expect(key({ 'x-forwarded-for': '::1' })).toBe('0:0:0:0::/64')
    expect(key({ 'x-forwarded-for': 'fe80::1%eth0' })).toBe('fe80:0:0:0::/64')
  })

  it('reads an IPv4 address written as IPv6 as the IPv4 address, in either form', () => {
    expect(key({ 'x-forwarded-for': '::ffff:203.0.113.7' })).toBe('203.0.113.7')
    expect(key({ 'x-forwarded-for': '::ffff:cb00:7107' })).toBe('203.0.113.7')
    expect(key({ 'x-forwarded-for': '::FFFF:CB00:7107' })).toBe('203.0.113.7')
  })

  it('counts an IPv4 tail as the two groups it is', () => {
    // 64:ff9b::/96 carries an IPv4 address in its last 32 bits
    expect(key({ 'x-forwarded-for': '64:ff9b::192.0.2.1' })).toBe(
      '64:ff9b:0:0::/64'
    )
    expect(key({ 'x-forwarded-for': '2001:db8:1:2:3:4:192.0.2.1' })).toBe(
      '2001:db8:1:2::/64'
    )
    expect(key({ 'x-forwarded-for': '2001:db8:1:2:3::192.0.2.1' })).toBe(
      '2001:db8:1:2::/64'
    )
  })

  it('takes the address out of an address with a port, and out of brackets', () => {
    expect(key({ 'x-forwarded-for': '203.0.113.7:4711' })).toBe('203.0.113.7')
    expect(key({ 'x-forwarded-for': '[2001:db8:aa:bb::1]' })).toBe(
      '2001:db8:aa:bb::/64'
    )
    expect(key({ 'x-forwarded-for': '[2001:db8:aa:bb::1]:443' })).toBe(
      '2001:db8:aa:bb::/64'
    )
    expect(key({ 'x-forwarded-for': '[::ffff:203.0.113.7]:80' })).toBe(
      '203.0.113.7'
    )
  })

  it('puts a request with no address, or something else, in one shared bucket', () => {
    expect(key({})).toBe(UNKNOWN_ADDRESS)
    expect(key({ 'x-forwarded-for': 'not an address' })).toBe(UNKNOWN_ADDRESS)
    expect(key({ 'x-forwarded-for': `${'9'.repeat(300)}` })).toBe(
      UNKNOWN_ADDRESS
    )
    expect(key({ 'x-forwarded-for': '203.0.113.300' })).toBe(UNKNOWN_ADDRESS)
    expect(key({ 'x-forwarded-for': '203.0.113.7:port' })).toBe(UNKNOWN_ADDRESS)
    expect(key({ 'x-forwarded-for': '[203.0.113.7' })).toBe(UNKNOWN_ADDRESS)
    expect(key({ 'x-forwarded-for': '1:2:3:4:5:6:7:8:9' })).toBe(
      UNKNOWN_ADDRESS
    )
  })
})
