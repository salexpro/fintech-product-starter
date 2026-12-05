/**
 * Opens a page with a full load, after the demo signed someone in. The
 * person changed, so nothing of the one before may stay in memory: not
 * the cached answers of the API, and not the note of a step-up.
 */
export function goTo(path: string) {
  window.location.assign(path)
}
