import type { StorybookConfig } from '@storybook/react-vite'
import tailwindcss from '@tailwindcss/vite'
import { mergeConfig } from 'vite'

// `title` names the built page ("Acme UI - Storybook"). Storybook reads
// it like any other option, but its config type does not list it.
const config: StorybookConfig & { title: string } = {
  title: 'Acme UI',
  stories: ['../*/*.stories.@(ts|tsx)'],
  // Holds favicon.svg, which replaces Storybook's own tab icon
  staticDirs: ['./public'],
  addons: [
    '@storybook/addon-docs',
    '@storybook/addon-a11y',
    '@storybook/addon-themes',
  ],
  framework: {
    name: '@storybook/react-vite',
    options: {},
  },
  core: {
    disableTelemetry: true,
  },
  async viteFinal(viteConfig) {
    return mergeConfig(viteConfig, {
      plugins: [tailwindcss()],
      // Storybook's own manager and docs bundles are large by design
      build: { chunkSizeWarningLimit: 1500 },
    })
  },
}

export default config
