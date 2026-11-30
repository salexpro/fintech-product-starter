import type { Meta, StoryObj } from '@storybook/react-vite'

import inlined from '@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline'
import fileUrl from '@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?url'

// Temporary: finds out which way of declaring a web font the visual
// snapshots render. Each line falls back to monospace when its face
// does not load. Not for merging.
const css = `
@font-face { font-family: 'ProbeB'; src: url(${fileUrl}) format('woff2'); font-weight: 100 900; }
@font-face { font-family: 'ProbeC'; src: url(${fileUrl}) format('woff2-variations'); font-weight: 100 900; }
@font-face { font-family: 'ProbeD'; src: url(${fileUrl}) format('woff2'); font-weight: 100 900; unicode-range: U+0000-00FF; }
@font-face { font-family: 'ProbeE'; src: url(${inlined}) format('woff2'); font-weight: 100 900; }
@font-face { font-family: 'ProbeF'; src: url(${fileUrl}); font-weight: 100 900; }
@font-face { font-family: 'ProbeG'; src: url(${fileUrl}) format('woff2'); }
@font-face { font-family: 'ProbeH'; src: url(${fileUrl}) format('woff2'); font-weight: 100 900; font-display: block; }
@font-face { font-family: 'ProbeI'; src: url(${inlined}) format('woff2-variations'); font-weight: 100 900; unicode-range: U+??; }
`

const lines: [string, string][] = [
  ['A fontsource face as bundled', "'Geist Variable', monospace"],
  ['B url, format woff2, weight range', "'ProbeB', monospace"],
  ['C url, format woff2-variations', "'ProbeC', monospace"],
  ['D url, woff2, explicit unicode-range', "'ProbeD', monospace"],
  ['E data URI, format woff2', "'ProbeE', monospace"],
  ['F url, no format', "'ProbeF', monospace"],
  ['G url, woff2, no weight range', "'ProbeG', monospace"],
  ['H url, woff2, font-display block', "'ProbeH', monospace"],
  ['I data URI, woff2-variations, U+??', "'ProbeI', monospace"],
  ['J the token stack', 'var(--font-sans)'],
  ['K generic sans-serif', 'sans-serif'],
  ['L system-ui', 'system-ui'],
  ['M ui-sans-serif then sans-serif', 'ui-sans-serif, sans-serif'],
  ['N monospace (what a failed probe looks like)', 'monospace'],
]

const meta = {
  title: 'Foundations/Font probe',
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

export const Probe: Story = {
  render: () => (
    <div>
      <style>{css}</style>
      <p style={{ fontSize: 20, margin: '6px 0' }}>
        O inherited, no family set here: Hamburgefonstiv 0123456789
      </p>
      <button type="button" style={{ fontSize: 20 }}>
        P a button, inherited: Hamburgefonstiv 0123456789
      </button>
      {lines.map(([label, family]) => (
        <p
          key={label}
          style={{ fontFamily: family, fontSize: 20, margin: '6px 0' }}
        >
          {label}: Hamburgefonstiv 0123456789
        </p>
      ))}
    </div>
  ),
}
