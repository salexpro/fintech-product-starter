/**
 * When a night of the demo begins, in UTC. The demo starts fresh once a
 * night, and two schedulers ask for it: the platform's from 04:00 on
 * (vercel.json), and a workflow after it, for a night on which the
 * platform's did not come (.github/workflows/demo-reset.yml). This is an
 * hour before the first of them, so a clock that runs a little slow does
 * not put its call into the night before.
 */
export const DEMO_NIGHT_BEGINS_UTC = 3

/** The same, for a sentence. */
export const DEMO_NIGHT_BEGINS = '03:00 UTC'

/**
 * When the night `now` belongs to began. It lasts until the next one
 * begins, since the workflow can start seven hours late. A limit on how
 * old the world may be would then reset the demo a second time at noon,
 * under whoever is looking at it.
 */
export function nightOf(now: Date): Date {
  const began = new Date(now)
  began.setUTCHours(DEMO_NIGHT_BEGINS_UTC, 0, 0, 0)
  if (began > now) began.setUTCDate(began.getUTCDate() - 1)
  return began
}
