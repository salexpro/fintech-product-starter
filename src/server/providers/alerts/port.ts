import 'server-only'

import type { AlertSeverity } from '~domain/alerts/checks'
import type { AlertMessageKind } from '~domain/alerts/words'

/** One message to whoever has to know. */
export interface AlertMessage {
  /**
   * The same for every try of this message. It can come a second time: when
   * the answer came too late, or the app died after it.
   */
  id: string
  /** The same for every message about one problem. A pager groups by it. */
  alertId: string
  /** That it began, that it goes on, or that it is over. */
  kind: AlertMessageKind
  severity: AlertSeverity
  /** All that has to be said, in plain text with the link on its last line. */
  text: string
}

/**
 * Where the app tells somebody that money has stopped moving. Who is on
 * call, and who is woken when they do not answer, is up to what is behind
 * it.
 */
export interface AlertsPort {
  /**
   * Resolves once the other side has taken the message.
   *
   * @throws ProviderError when it has not. The message is tried again, for
   * as long as it takes. Its code is kept and shown, its text only logged:
   * neither may hold the address.
   */
  send(message: AlertMessage): Promise<void>
}
