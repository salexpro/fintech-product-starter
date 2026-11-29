import { addons } from 'storybook/manager-api'
import { create } from 'storybook/theming'

// The public site the Storybook belongs to. Storybook is built and
// deployed on its own, so it cannot read the app's settings.
const SITE_URL = 'https://fintech-starter.salex.pro'

// Storybook's own interface cannot read CSS variables or oklch(), so
// these are hex copies of tokens in @acme/design-tokens (theme.css).
const neutral = {
  10: '#f9fafc',
  30: '#e2e6ed',
  50: '#8b939f',
  70: '#4a5361',
  100: '#080b12',
}
const brand = '#00764b' // primary-60
const white = '#ffffff'

addons.setConfig({
  theme: create({
    base: 'light',
    brandTitle: 'Acme UI',
    brandUrl: SITE_URL,
    brandTarget: '_self',

    colorPrimary: brand,
    colorSecondary: brand,

    appBg: neutral[10],
    appContentBg: white,
    appPreviewBg: neutral[10],
    appBorderColor: neutral[30],
    appBorderRadius: 10,

    textColor: neutral[100],
    textMutedColor: neutral[70],
    textInverseColor: neutral[10],

    barBg: white,
    barTextColor: neutral[70],
    barSelectedColor: brand,
    barHoverColor: brand,

    inputBg: white,
    inputBorder: neutral[50],
    inputTextColor: neutral[100],
    inputBorderRadius: 10,
  }),
})

// Storybook ends every tab title with its own name ("Button ⋅ Storybook").
// Show the brand there instead.
const titleElement = document.querySelector('title')
if (titleElement) {
  new MutationObserver(() => {
    const branded = document.title.replace(/Storybook$/, 'Acme UI')
    if (branded !== document.title) document.title = branded
  }).observe(titleElement, { childList: true })
}
