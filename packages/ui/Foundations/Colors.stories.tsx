import type { Meta, StoryObj } from '@storybook/react-vite'

const STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const
const RAMPS = ['primary', 'secondary', 'neutral'] as const

const SEMANTIC = {
  Surfaces: [
    'canvas',
    'surface',
    'surface-muted',
    'surface-hover',
    'surface-inverse',
    'overlay',
  ],
  Text: ['fg', 'fg-muted', 'fg-subtle', 'fg-disabled', 'fg-inverse'],
  Lines: ['border', 'border-strong', 'ring'],
  Brand: ['brand', 'brand-hover', 'brand-subtle', 'brand-fg', 'fg-on-brand'],
  Accent: ['accent', 'accent-subtle', 'accent-fg', 'fg-on-accent'],
  Status: [
    'success-10',
    'success-100',
    'warning-10',
    'warning-100',
    'danger-10',
    'danger-100',
    'info-10',
    'info-100',
  ],
  Money: ['positive', 'positive-10', 'negative', 'negative-10'],
} as const

function Swatch({ token }: { token: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div
        className="h-12 rounded-control border border-border"
        style={{ background: `var(--color-${token})` }}
      />
      <code className="font-mono text-caption text-fg-muted">{token}</code>
    </div>
  )
}

function Ramps() {
  return (
    <div className="flex flex-col gap-6">
      {RAMPS.map((ramp) => (
        <section key={ramp} className="flex flex-col gap-2">
          <h3 className="text-h4 capitalize">{ramp}</h3>
          <div className="grid grid-cols-5 gap-3 sm:grid-cols-10">
            {STEPS.map((step) => (
              <Swatch key={step} token={`${ramp}-${step}`} />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

function Semantic() {
  return (
    <div className="flex flex-col gap-6">
      {Object.entries(SEMANTIC).map(([group, tokens]) => (
        <section key={group} className="flex flex-col gap-2">
          <h3 className="text-h4">{group}</h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {tokens.map((token) => (
              <Swatch key={token} token={token} />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

const meta = {
  title: 'Foundations/Colors',
  parameters: { layout: 'padded' },
  tags: ['!autodocs'],
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

/** Primitive ramps. Components never use these directly. */
export const PrimitiveRamps: Story = { render: () => <Ramps /> }

/** Semantic tokens. These switch with the theme toolbar. */
export const SemanticTokens: Story = {
  render: () => <Semantic />,
  parameters: {
    percy: {
      additionalSnapshots: [
        { suffix: ' (light)', globals: { theme: 'light' } },
      ],
    },
  },
}
