import 'server-only'

/** One mail to one person. */
export interface EmailMessage {
  /**
   * The same for every try of this mail. A provider that is told the same
   * id twice sends one mail. Hand it on as the idempotency key.
   */
  id: string
  to: string
  subject: string
  /** Plain text. A link stands on a line of its own. */
  text: string
}

/** Mail to a person who has an account here. */
export interface EmailPort {
  /**
   * Resolves once the provider has taken the mail. That it arrives, nobody
   * here can know.
   *
   * @throws ProviderError when it has not. `retryable: false` is for a mail
   * that will never go, such as one to an address the provider refuses. No
   * message of an error may hold the text of the mail: it can have a link
   * to a new password in it, and errors are logged.
   */
  send(message: EmailMessage): Promise<void>
}
