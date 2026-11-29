import { create } from 'storybook/theming'

// The public site the Storybook belongs to. Storybook is built and
// deployed on its own, so it cannot read the app's settings.
const SITE_URL = 'https://fintech-starter.salex.pro'

// Storybook's own interface cannot read CSS variables or oklch(), so
// these are hex copies of tokens in @acme/design-tokens (theme.css).
const neutral = {
  10: '#f9fafc',
  40: '#cfd5de',
  50: '#8b939f',
  60: '#616977',
  80: '#2b3340',
  90: '#131922',
  100: '#080b12',
}
const primary = {
  40: '#62d19a',
  60: '#00764b',
}

/**
 * The look of Storybook's own interface and its docs pages: dark. The
 * stories themselves take their colours from the tokens. They start in
 * the light theme and follow the theme switch in the toolbar.
 */
export const acmeTheme = create({
  base: 'dark',
  brandTitle: 'Acme UI',
  brandUrl: SITE_URL,
  brandTarget: '_self',

  colorPrimary: primary[60],
  colorSecondary: primary[60],

  appBg: neutral[100],
  appContentBg: neutral[90],
  appPreviewBg: neutral[100],
  appBorderColor: neutral[80],
  appBorderRadius: 10,

  textColor: neutral[10],
  textMutedColor: neutral[40],
  textInverseColor: neutral[100],

  barBg: neutral[90],
  barTextColor: neutral[50],
  barSelectedColor: primary[40],
  barHoverColor: primary[40],

  inputBg: neutral[100],
  inputBorder: neutral[60],
  inputTextColor: neutral[10],
  inputBorderRadius: 10,
})
