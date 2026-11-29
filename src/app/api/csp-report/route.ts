import { parseCspReports } from '~server/csp-report'
import { readBodyText } from '~server/http/read-body'

const MAX_BYTES = 16 * 1024
const ACCEPTED_TYPES = [
  'application/csp-report',
  'application/reports+json',
  'application/json',
]

/**
 * Receives Content-Security-Policy violation reports from browsers and
 * logs a one-line summary of each. Always answers 204 for a well-formed
 * report, so browsers do not retry.
 */
export async function POST(request: Request) {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim()
  if (!type || !ACCEPTED_TYPES.includes(type)) {
    return new Response(null, { status: 415 })
  }
  // A fast answer for a body that says it is too large. A chunked body
  // says nothing, so the read below counts the bytes as well.
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) {
    return new Response(null, { status: 413 })
  }

  let payload: unknown
  try {
    const text = await readBodyText(request, MAX_BYTES)
    if (text === null) return new Response(null, { status: 413 })
    payload = JSON.parse(text)
  } catch {
    return new Response(null, { status: 400 })
  }

  for (const violation of parseCspReports(payload)) {
    console.warn(JSON.stringify({ event: 'csp.violation', ...violation }))
  }
  return new Response(null, { status: 204 })
}
