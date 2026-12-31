# @acme/design-tokens

Colour, type, radius, shadow and motion tokens for Tailwind CSS v4.

```css
@import 'tailwindcss';
@import '@acme/design-tokens';
```

- `theme.css`: primitive ramps (primary, secondary, neutral, steps 10 to
  100), semantic tokens for light and dark themes, and the type, radius,
  shadow and motion scales. Tailwind's default palette is off.
- `fonts.css`: Geist and Geist Mono families. The host loads the files
  (next/font in the app, Fontsource in Storybook).
- `animations.css`: overlay entry and exit animations, a shake, and what
  shows while something is on its way.

Components use semantic tokens (`bg-surface`, `text-fg-muted`,
`border-border`, `bg-brand`, `text-success-100`, `text-negative`), never
primitives or raw colours. The theme follows the system.
`data-theme="light"` or `data-theme="dark"` on `<html>` forces one, and
`data-theme="dark"` on any element renders that part dark.
