import type { DemoAuthenticatorView } from './use-demo-authenticator'
import { groupCode } from './use-demo-authenticator'

/**
 * The code and its seconds left, or why there is none yet: the part the
 * panel and the step-up dialog share. The seconds tick every second and
 * are not announced: a countdown read aloud would drown everything.
 */
export function DemoAuthenticatorStatus({
  view,
}: {
  view: Exclude<DemoAuthenticatorView, { status: 'gone' }>
}) {
  switch (view.status) {
    case 'ready':
      return (
        <p className="flex items-baseline gap-2">
          <span className="font-mono text-h4 tabular-nums">
            {groupCode(view.code)}
          </span>
          <span className="text-caption text-fg-muted tabular-nums">
            {view.left} s left
          </span>
        </p>
      )
    case 'waiting':
      return (
        <p className="text-body-sm text-fg-muted">
          Too many requests for the code. Trying again in {view.seconds} s.
        </p>
      )
    case 'failed':
      return (
        <p className="text-body-sm text-fg-muted">
          The code could not be loaded. Trying again.
        </p>
      )
    case 'loading':
      return <p className="text-body-sm text-fg-muted">Loading the code</p>
  }
}
