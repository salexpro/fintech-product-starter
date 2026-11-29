import { addons } from 'storybook/manager-api'

import { acmeTheme } from './theme'

addons.setConfig({ theme: acmeTheme })

// Storybook ends every tab title with its own name ("Button ⋅ Storybook").
// Show the brand there instead.
const titleElement = document.querySelector('title')
if (titleElement) {
  new MutationObserver(() => {
    const branded = document.title.replace(/Storybook$/, 'Acme UI')
    if (branded !== document.title) document.title = branded
  }).observe(titleElement, { childList: true })
}
