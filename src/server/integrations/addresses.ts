import 'server-only'

import { BlockList, isIP } from 'node:net'

/**
 * Which addresses a webhook may be sent to: public ones, and nothing
 * else. An admin types the URL, and the app would make the call from
 * inside its own network, where the database, the platform's metadata
 * service and other people's machines answer (docs/security.md).
 */

/** IPv4 ranges that are not the public internet, by the IANA registry. */
const REFUSED_IPV4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  // A public address that a large cloud uses for a service inside its
  // own networks
  ['168.63.129.16', 32],
] as const

/**
 * IPv6 is the other way round: only global unicast passes, so loopback,
 * link-local, unique local, multicast, IPv4-mapped and NAT64 addresses
 * are refused without being named. These are the ranges inside global
 * unicast that lead elsewhere.
 */
const GLOBAL_IPV6 = ['2000::', 3] as const
const REFUSED_IPV6 = [
  // Protocol assignments, Teredo among them, which carries an IPv4 address
  ['2001::', 23],
  ['2001:db8::', 32],
  // 6to4, which carries an IPv4 address
  ['2002::', 16],
  ['3fff::', 20],
] as const

function listOf(
  ranges: readonly (readonly [string, number])[],
  family: 'ipv4' | 'ipv6'
) {
  const list = new BlockList()
  for (const [net, prefix] of ranges) list.addSubnet(net, prefix, family)
  return list
}

const refusedIpv4 = listOf(REFUSED_IPV4, 'ipv4')
const globalIpv6 = listOf([GLOBAL_IPV6], 'ipv6')
const refusedIpv6 = listOf(REFUSED_IPV6, 'ipv6')

/**
 * Whether the text is an address on the public internet. Anything that
 * is not an address in its usual form is refused, and so is one with a
 * zone, which only means something on one machine.
 */
export function isPublicAddress(address: string): boolean {
  if (address.includes('%')) return false
  switch (isIP(address)) {
    case 4:
      return !refusedIpv4.check(address, 'ipv4')
    case 6:
      return (
        globalIpv6.check(address, 'ipv6') && !refusedIpv6.check(address, 'ipv6')
      )
    default:
      return false
  }
}
