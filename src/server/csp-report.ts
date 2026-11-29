import 'server-only'

/** One CSP violation, reduced to what is safe and useful to log. */
export interface CspViolation {
  directive?: string
  /** Origin of the blocked resource, or a keyword such as inline or eval. */
  blocked?: string
  /** Path of the page that reported it, without the query string. */
  page?: string
  disposition?: string
}

type Json = Record<string, unknown>

const asString = (value: unknown) =>
  typeof value === 'string' && value ? value.slice(0, 200) : undefined

// Keep only the origin or path: query strings can carry tokens
function originOf(value: unknown) {
  const text = asString(value)
  if (!text) return undefined
  try {
    return new URL(text).origin
  } catch {
    return text
  }
}

function pathOf(value: unknown) {
  const text = asString(value)
  if (!text) return undefined
  try {
    return new URL(text).pathname
  } catch {
    return undefined
  }
}

function fromBody(body: Json): CspViolation {
  return {
    directive: asString(
      body['effective-directive'] ??
        body.effectiveDirective ??
        body['violated-directive']
    ),
    blocked: originOf(body['blocked-uri'] ?? body.blockedURL),
    page: pathOf(body['document-uri'] ?? body.documentURL),
    disposition: asString(body.disposition),
  }
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Reads both report formats: the report-uri body ({ "csp-report": ... })
 * and the Reporting API batch ([{ type: "csp-violation", body: ... }]).
 * Returns at most 10 violations.
 */
export function parseCspReports(payload: unknown): CspViolation[] {
  if (isObject(payload) && isObject(payload['csp-report'])) {
    return [fromBody(payload['csp-report'])]
  }
  if (Array.isArray(payload)) {
    return payload
      .filter(
        (entry): entry is Json & { body: Json } =>
          isObject(entry) &&
          entry.type === 'csp-violation' &&
          isObject(entry.body)
      )
      .slice(0, 10)
      .map((entry) => fromBody(entry.body))
  }
  return []
}
