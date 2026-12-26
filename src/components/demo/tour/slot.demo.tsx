import { pageTour } from '~server/demo/tour'

import { TourBar } from './TourBar'

/**
 * The tour's bar in the page the server renders, so nothing moves when it
 * shows. Nothing while no tour is on.
 *
 * The bar shows itself in the app and the console only. It is mounted
 * outside them too, so that a link from there into the app finds it.
 */
export async function TourSlot() {
  const tour = await pageTour()
  return tour && <TourBar initial={tour} />
}
