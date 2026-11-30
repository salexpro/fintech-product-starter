import type { Preview } from '@storybook/react-vite'
import { withThemeByDataAttribute } from '@storybook/addon-themes'

import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import { followDocsPageTheme, followToolbarTheme } from './own-frame'
import './preview.css'
import { acmeTheme } from './theme'

// Stories start in the light theme. Storybook's own interface stays
// dark (theme.ts).
const themes = { light: 'light', dark: 'dark' }
const defaultTheme = 'light'

// A docs page takes its theme from the toolbar, and a story in its own
// frame takes it from the docs page
followToolbarTheme(themes, defaultTheme)
followDocsPageTheme()

const preview: Preview = {
  parameters: {
    layout: 'padded',
    controls: {
      expanded: true,
      matchers: {
        color: /(background|color)$/i,
      },
    },
    // The theme toggle sets the canvas colour, so the backgrounds tool is
    // not needed.
    backgrounds: { disable: true },
    viewport: {
      options: {
        smallMobile: {
          name: 'Small phone',
          styles: { width: '320px', height: '640px' },
          type: 'mobile',
        },
        mobile: {
          name: 'Mobile',
          styles: { width: '375px', height: '812px' },
          type: 'mobile',
        },
        tablet: {
          name: 'Tablet',
          styles: { width: '768px', height: '1024px' },
          type: 'tablet',
        },
        desktop: {
          name: 'Desktop',
          styles: { width: '1440px', height: '960px' },
          type: 'desktop',
        },
      },
    },
    // Docs pages use the same look as Storybook's own interface
    docs: { theme: acmeTheme },
    a11y: {
      // Fail the story's accessibility panel on violations instead of
      // only listing them.
      test: 'error',
    },
    options: {
      storySort: {
        order: ['Foundations', 'Components'],
      },
    },
  },
  decorators: [
    withThemeByDataAttribute({
      themes,
      defaultTheme,
      attributeName: 'data-theme',
    }),
  ],
  tags: ['autodocs'],
}

export default preview
