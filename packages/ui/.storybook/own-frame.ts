import { GLOBALS_UPDATED, SET_GLOBALS } from 'storybook/internal/core-events'
import { addons } from 'storybook/preview-api'

/**
 * Docs settings for a story that starts with an overlay open: a dialog,
 * an open select, a toast.
 *
 * On a docs page every story shares one document, so the overlay would
 * cover the whole page and take the focus. This gives the story its own
 * frame there, `height` tall. The story's own page and the visual
 * snapshots stay as they are.
 */
export function inOwnFrame(height: string) {
  return { story: { inline: false, height } }
}

/** The docs page this frame sits in, if it sits in one. */
function docsPageAround(): Document | null {
  if (window.parent === window) return null
  try {
    const page = window.parent.document
    return page.getElementById('storybook-docs') ? page : null
  } catch {
    // The parent is another site and cannot be read
    return null
  }
}

/** The part of SET_GLOBALS and GLOBALS_UPDATED that is read here. */
interface GlobalsPayload {
  globals?: Record<string, unknown>
}

/**
 * Keeps the theme on the preview's own `<html>` equal to the theme
 * switch in the toolbar, on a docs page as on a story's page.
 *
 * The themes addon writes the same attribute, but only from a story
 * that renders in this document. A docs page whose stories all sit in
 * their own frames renders none, so the attribute was never written
 * there and the frames had no theme to follow. This reads the theme
 * global whenever the preview sets or updates its globals. A global
 * that is not set means the default theme.
 *
 * A story in its own frame skips this and follows the page instead
 * (`followDocsPageTheme`).
 */
export function followToolbarTheme(
  themes: Record<string, string>,
  defaultTheme: string
) {
  if (docsPageAround()) return

  const root = document.documentElement
  // Storybook calls a listener with the event as `this`
  function write(
    this: { source?: string } | undefined,
    { globals }: GlobalsPayload = {}
  ) {
    // A framed story on a docs page sends its own globals to the page,
    // with the theme left at its default. Storybook marks an event that
    // came from another window with a source, so only the events this
    // preview sent, which carry the toolbar's theme, count.
    if (this?.source) return
    const selected = globals?.theme
    const key =
      typeof selected === 'string' && Object.hasOwn(themes, selected)
        ? selected
        : defaultTheme
    const theme = themes[key]
    if (theme && root.getAttribute('data-theme') !== theme) {
      root.setAttribute('data-theme', theme)
    }
  }

  // It only listens, and never sends globals of its own
  void addons.ready().then((channel) => {
    channel.on(SET_GLOBALS, write)
    channel.on(GLOBALS_UPDATED, write)
  })
}

/**
 * A story in its own frame is a second copy of the preview, and the
 * theme switch in the toolbar does not reach it. This keeps the frame's
 * theme equal to the docs page around it. The page's own theme comes
 * from the toolbar through `followToolbarTheme`, whether or not the
 * page renders a story of its own.
 *
 * It copies the attribute and leaves Storybook's globals alone: an
 * update sent from the frame would reach the docs page too and make it
 * load the frame again.
 */
export function followDocsPageTheme() {
  const page = docsPageAround()
  if (!page) return

  const frame = document.documentElement
  const follow = () => {
    const theme = page.documentElement.getAttribute('data-theme')
    if (theme && frame.getAttribute('data-theme') !== theme) {
      frame.setAttribute('data-theme', theme)
    }
  }
  follow()

  // The page changes with the toolbar (followToolbarTheme). The frame is
  // watched as well, because the themes addon in the frame writes its
  // own value, the default theme, on every render.
  const changes = new MutationObserver(follow)
  const themeOnly = { attributes: true, attributeFilter: ['data-theme'] }
  changes.observe(page.documentElement, themeOnly)
  changes.observe(frame, themeOnly)
}
