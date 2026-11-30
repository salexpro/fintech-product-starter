import type { Meta, StoryObj } from '@storybook/react-vite'

import inlined from '@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline'

// Temporary: which kind of rule can set the font of <html> in the visual
// snapshots. Geist means the rule won, monospace that it won but the
// face did not load, serif that something else set the font.
const face = `@font-face { font-family: 'RootProbe'; src: url(${inlined}) format('woff2'); font-weight: 100 900; }`
const family = `'RootProbe', monospace`
const show = `
html::before { content: "html::before: Hamburgefonstiv 0123456789"; display: block; font-size: 22px; }
`

const strategies = {
  Control: '',
  UnlayeredHtml: `html { font-family: ${family}; }`,
  UnlayeredRoot: `:root { font-family: ${family}; }`,
  UnlayeredHtmlRoot: `html:root { font-family: ${family}; }`,
  LayeredImportant: `@layer probe { html { font-family: ${family} !important; } }`,
  UnlayeredImportant: `html { font-family: ${family} !important; }`,
  UnlayeredBody: `body { font-family: ${family}; }`,
} as const

const meta = {
  title: 'Foundations/Font root',
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const story = (name: keyof typeof strategies): Story => ({
  render: () => (
    <div>
      <style>{face + show + strategies[name]}</style>
      <p style={{ fontSize: 22, margin: '8px 0' }}>
        {name}: inherited text, Hamburgefonstiv 0123456789
      </p>
      <pre style={{ fontSize: 14 }}>{strategies[name] || '(no rule)'}</pre>
    </div>
  ),
})

export const Control = story('Control')
export const UnlayeredHtml = story('UnlayeredHtml')
export const UnlayeredRoot = story('UnlayeredRoot')
export const UnlayeredHtmlRoot = story('UnlayeredHtmlRoot')
export const LayeredImportant = story('LayeredImportant')
export const UnlayeredImportant = story('UnlayeredImportant')
export const UnlayeredBody = story('UnlayeredBody')
