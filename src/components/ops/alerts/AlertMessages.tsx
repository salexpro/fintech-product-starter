import { messageInWords, type Alert } from './alerts-query'

/**
 * What was said about an alert, word for word, the latest first. Of the
 * reminders only the last, with how many there were.
 */
export function AlertMessages({ messages }: Pick<Alert, 'messages'>) {
  const count = messages.reduce((sum, { times }) => sum + times, 0)
  return (
    <details className="group">
      <summary className="w-fit cursor-pointer rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
        Messages ({count})
      </summary>
      <ol className="mt-3 flex flex-col gap-3">
        {messages.map((message) => (
          <li key={message.id} className="flex flex-col gap-1">
            <span className="text-caption text-fg-muted">
              {messageInWords(message)}
            </span>
            <p className="max-w-prose rounded-card bg-surface-muted px-4 py-3 text-body-sm break-words whitespace-pre-line text-fg">
              {message.text}
            </p>
          </li>
        ))}
      </ol>
    </details>
  )
}
