/** A link of a shell, in the bar at the top or the tabs at the bottom. */
export interface ShellLink {
  href: string
  label: string
  /** Mark it for this path only, not for the pages under it. */
  exact?: boolean
  /** Other pages that belong to it, such as Deposit to Transfers. */
  also?: readonly string[]
}

const isUnder = (pathname: string, path: string) =>
  pathname === path || pathname.startsWith(`${path}/`)

/** Whether the page on screen is this link's, or belongs to it. */
export function isCurrentLink(
  pathname: string,
  { href, exact, also = [] }: ShellLink
): boolean {
  if (exact ? pathname === href : isUnder(pathname, href)) return true
  return also.some((path) => isUnder(pathname, path))
}
