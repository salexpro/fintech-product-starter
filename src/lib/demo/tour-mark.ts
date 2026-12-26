import { TOUR_LIFETIME_MS, TOUR_STEPS, type TourStep } from '~domain/demo/tour'
import { SESSION_COOKIE_PREFIX } from '~lib/auth/session-cookie'

/**
 * The mark of a tour that is on, in a cookie: when it started, by the
 * server's clock, and the furthest step the visitor has opened.
 *
 * The browser writes it, and the server reads it to have the tour's bar
 * in the page from the first paint. It holds no secret and gives no
 * access: whose payment the bar shows comes from the journey cookie,
 * which only the server can make (src/server/demo/journeys.ts). A mark
 * someone made up shows them their own tour at another step.
 */
export const TOUR_COOKIE = `${SESSION_COOKIE_PREFIX}.demo_tour`

export interface TourMark {
  startedAt: Date
  reached: TourStep
}

const VALUE = new RegExp(`^(\\d{13})\\.(${TOUR_STEPS.join('|')})$`)

/** The mark among these cookies, as a Cookie header or document.cookie has them. */
export function readTourMark(cookies: string | null): TourMark | null {
  for (const pair of (cookies ?? '').split(';')) {
    const at = pair.indexOf('=')
    if (pair.slice(0, at).trim() !== TOUR_COOKIE) continue
    const match = VALUE.exec(pair.slice(at + 1).trim())
    if (!match) return null
    return {
      startedAt: new Date(Number(match[1])),
      reached: match[2] as TourStep,
    }
  }
  return null
}

const cookie = (value: string, seconds: number, secure: boolean) =>
  [
    `${TOUR_COOKIE}=${value}`,
    'Path=/',
    `Max-Age=${seconds}`,
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
  ].join('; ')

const onHttps = () => window.location.protocol === 'https:'

/** Writes the mark, in place of the one there was. In the browser only. */
export function writeTourMark({ startedAt, reached }: TourMark): void {
  document.cookie = cookie(
    `${startedAt.getTime()}.${reached}`,
    TOUR_LIFETIME_MS / 1000,
    onHttps()
  )
}

/** Takes the mark away: the tour is over. In the browser only. */
export function clearTourMark(): void {
  document.cookie = cookie('', 0, onHttps())
}
