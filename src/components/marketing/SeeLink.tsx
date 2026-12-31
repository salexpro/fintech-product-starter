import Link from 'next/link'
import { ArrowRight, ArrowUpRight } from 'lucide-react'

import { demoLink, type SeeKey } from '~components/demo/see'

import { inRepo, linkClass } from './Inventory'

/**
 * The link of a card in the plain part. Whoever reads that part does not read
 * code, so in the public demo it leads to the moment itself. A clone without a
 * demo leads to the page that explains it.
 */
export function SeeLink({
  demo,
  see,
  path,
  problem,
}: {
  demo: boolean
  see: SeeKey | 'tour'
  /** A path in the repository, for a page without a demo. */
  path: string
  /** The links share a label, so each is named with its problem. */
  problem: string
}) {
  return demo ? (
    <Link
      href={demoLink(see)}
      className={linkClass}
      aria-label={`See it in the demo: ${problem}`}
    >
      See it in the demo
      <ArrowRight aria-hidden />
    </Link>
  ) : (
    <a
      href={inRepo(path)}
      target="_blank"
      rel="noreferrer"
      className={linkClass}
      aria-label={`How it works: ${problem}`}
    >
      How it works
      <ArrowUpRight aria-hidden />
    </a>
  )
}
