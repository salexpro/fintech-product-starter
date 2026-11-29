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

/**
 * A story in its own frame is a second copy of the preview, and the
 * theme switch in the toolbar does not reach it. This keeps the frame's
 * theme equal to the docs page around it.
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

  // The page changes with the toolbar. The frame is watched as well,
  // because the themes addon writes its own value on every render.
  const changes = new MutationObserver(follow)
  const themeOnly = { attributes: true, attributeFilter: ['data-theme'] }
  changes.observe(page.documentElement, themeOnly)
  changes.observe(frame, themeOnly)
}
