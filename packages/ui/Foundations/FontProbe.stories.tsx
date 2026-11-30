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

// Which selector forms reach <html> in the renderer. Each marker shows
// its own text when its rule matched, and "NOT matched" otherwise.
const markerCss = `
html, :host { --probe-1: "matched"; }
html { --probe-2: "matched"; }
:root { --probe-3: "matched"; }
:root, :host { --probe-4: "matched"; }
@layer probe { html, :host { --probe-5: "matched"; } }
@layer probe { html { --probe-6: "matched"; } }
html::before { content: "html::before, the font of html itself: Hamburgefonstiv 0123456789"; display: block; font-size: 20px; }
body::before { content: "body::before, the font of body itself: Hamburgefonstiv 0123456789"; display: block; font-size: 20px; }
#storybook-root::before { content: "#storybook-root::before: Hamburgefonstiv 0123456789"; display: block; font-size: 20px; }
.marker::after { font-family: monospace; }
.m1::after { content: var(--probe-1, "NOT matched"); }
.m2::after { content: var(--probe-2, "NOT matched"); }
.m3::after { content: var(--probe-3, "NOT matched"); }
.m4::after { content: var(--probe-4, "NOT matched"); }
.m5::after { content: var(--probe-5, "NOT matched"); }
.m6::after { content: var(--probe-6, "NOT matched"); }
`

const markers: [string, string][] = [
  ['m1', 'unlayered "html, :host"'],
  ['m2', 'unlayered "html"'],
  ['m3', 'unlayered ":root"'],
  ['m4', 'unlayered ":root, :host"'],
  ['m5', 'layered "html, :host"'],
  ['m6', 'layered "html"'],
]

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
      <style>{markerCss}</style>
      {markers.map(([name, label]) => (
        <p
          key={name}
          className={`marker ${name}`}
          style={{ fontFamily: 'monospace', fontSize: 16, margin: '4px 0' }}
        >
          {label}:{' '}
        </p>
      ))}
      <p style={{ fontFamily: 'monospace', fontSize: 16, margin: '4px 0' }}>
        italic below means a layered &quot;html, :host&quot; rule set a property
        that is inherited
      </p>
      <p style={{ fontSize: 20, margin: '6px 0' }}>
        O inherited, no family set here: Hamburgefonstiv 0123456789
      </p>
      <p
        style={{
          fontSize: 20,
          margin: '6px 0',
          fontFamily: 'var(--default-font-family)',
        }}
      >
        R var(--default-font-family) alone: Hamburgefonstiv 0123456789
      </p>
      <p
        style={{
          fontSize: 20,
          margin: '6px 0',
          fontFamily:
            'var(--default-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji")',
        }}
      >
        S the declaration of the reset, inline: Hamburgefonstiv 0123456789
      </p>
      <p
        style={{
          fontSize: 20,
          margin: '6px 0',
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
        }}
      >
        T the fallback list of the reset alone: Hamburgefonstiv 0123456789
      </p>
      <p
        style={{
          fontSize: 20,
          margin: '6px 0',
          fontFamily:
            'var(--font-geist-sans, "Geist Variable"), ui-sans-serif, system-ui, sans-serif',
        }}
      >
        U the value of the variable, inline: Hamburgefonstiv 0123456789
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
