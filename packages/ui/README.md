# @acme/ui

React components for Acme products, built on `@acme/design-tokens`.

```tsx
import { Button, Field, Input } from '@acme/ui'
```

Run Storybook with `pnpm storybook` from the repo root (port 6006), or
build it with `pnpm build-storybook`.

To host it, make a second Vercel project with `packages/ui` as its root
directory. The `vercel.json` here is for that project. Without it, Vercel
would build Storybook with the app's `vercel.json` from the repo root.

## Conventions

- **One folder per component.** `Button/Button.tsx`, `Button/Button.stories.tsx`
  and `Button/index.ts`. Tests sit next to them as `Button.test.tsx`. The
  root `index.ts` re-exports every folder.
- **Variants through CVA.** Visual options (`variant`, `size`, `tone`) are
  `class-variance-authority` variants, and the variants object is exported
  for reuse (`buttonVariants`).
- **Tokens only.** Use semantic token classes such as `bg-surface`,
  `text-fg-muted`, `border-border-strong`, `bg-brand` and `text-danger-100`.
  No hex values, no primitive ramps (`primary-60`) and no Tailwind default
  colours, which are switched off anyway. A colour that is missing is a
  token to add in `@acme/design-tokens`, not a one-off in a component.
- **Class names through `cn`.** It merges `className` overrides and knows
  the custom type, radius and shadow scales.
- **Radix for behaviour.** Dialog, Popover, Tooltip, Select, Switch,
  Checkbox, Tabs, RadioGroup and Avatar wrap Radix primitives, which bring
  focus management, keyboard support and ARIA.
- **Icons from `lucide-react`.**
- **Accessible by default.** Icon-only buttons require `aria-label`; form
  controls inside `Field` get their label, hint and error wired through
  `id` and `aria-describedby`; what moves stays still for
  people who ask for reduced motion, and what only fades may fade.
- **`closed:`, not `disabled:`, for how a closed control looks.** It also
  covers a control that a fieldset closes, and leaves out one that only
  waits for the page to go live.
- **Stories are required.** Every component has stories for each variant
  and state (default, hover-free states such as disabled, loading, error,
  empty). Storybook's accessibility panel fails on violations, and Percy
  snapshots the built Storybook.
- **Amounts are decimal strings.** `AmountInput` and `AmountDisplay` take
  and return plain decimal strings such as `"1234.50"`. They group, cut
  and round the digits as text (`lib/amount.ts`) and never turn a value
  into a number, so large and precise amounts stay exact. Compare two
  amounts with `compareDecimals`.
- **Amount entry reads what a person types as a person would.** In
  `AmountInput` "12,5" and "12.5" are the same amount, so a phone keypad
  with either key works. A mark before three digits stands between groups:
  "1,500.00" and "1.500,00" are both 1500. With more than two decimals
  "1,500" could also be 1.5, and the marks of the field's `locale` (en-US
  by default) decide. Whenever a typed mark was taken for grouping, or
  could have been, the field says in full what it read, under itself. It
  groups the digits it shows, and the value it reports always uses ".".
- **A paste is refused when it reads two ways.** It can be in any common
  style, such as "1.234,56" or "1 234,56". One that could be two amounts,
  such as "1,234", or that has a word other than a currency, such as
  "$22.3K" or "50 cents", is refused and reported through
  `onPasteRefused`.
- **No app or domain imports.** The kit knows nothing about Next.js, the
  API or the ledger. The app passes in the asset's code, symbol and
  decimals.
- **Security components show, they do not decide.** `OTPInput`,
  `StepUpDialog` and `StepUpButton` take a code and hand it to a
  callback. Whether the code is right, and whether an action needs one,
  is the server's answer. The dialog closes only after that answer, and
  cannot be closed while it waits.
- **One live region per screen, always mounted.** A `role="status"`
  element that mounts with its text is often not announced. `LiveRegion`
  is mounted once around a screen (the app's providers do it) and
  `useAnnounce()` replaces the words in it: a status that changed by
  polling, a removal, a notice after a decision. The region is polite,
  and the same words said twice are read twice.
- **Focus goes somewhere on purpose after an action.** When an action
  removes or disables the control that had focus, or an answer marks a
  field invalid, `useFocusAfter()` moves focus once the screen has
  rendered: to the status heading (give it `tabIndex={-1}`), or to
  `firstInvalidField(form)`, whose error is tied to it through
  `aria-describedby`. `Field` does that wiring for a single control. For
  a group, such as a set of radio buttons, set `aria-required`,
  `aria-invalid` and `aria-describedby` on the group yourself.
- **Tabs have panels.** A `TabsTrigger` points at its `TabsContent`
  through `aria-controls`, so a tab list always renders a `TabsContent`
  for every tab, with the content inside it. A switch between two views
  of one list, with no panel of its own for each choice, is a radio
  group, not tabs: `SegmentedControl` for a few short words, such as how
  far back a chart goes, and `RadioCardGroup` for choices that need a
  sentence. Give a choice a `name` when its label is short for something:
  "1W" is read out as "1 week".
- **A chart can be read without seeing it.** `LineChart` and `BarChart`
  are one stop for the Tab key each. The arrow keys go from value to
  value, and Home and End to the ends. A screen reader hears each value
  as that of a slider, and has a table of them. The colour of a line says
  nothing alone: write the change next to it, with its sign. `Sparkline`
  has no words of its own and is hidden from a screen reader, so the row
  it stands in has to say the change.
- **A chart does not move.** It is drawn on the server, in parts of its
  width, and nothing is measured in the browser. Times are written in the
  browser, for the zone of the person who reads, in places that are kept
  for them. The room for a reading is there before there is one. While
  another range loads, pass `loading` and the old line steps back.
- **A chart draws what it gets.** Values are decimal strings, and
  `formatValue` writes them. `lib/chart.ts` turns them into numbers for
  one thing, to know where to draw. One value is a level line. With none
  the chart draws nothing, so say why in its place with `ContentState`.
- **`AssetMark` stands next to a name, `CurrencyBadge` alone.** The mark
  is hidden from a screen reader, because the row writes what it is.
- **A story that starts open gets its own frame.** Use `inOwnFrame`
  from `.storybook/own-frame` on any story that opens a dialog, a list
  or a toast on load, with a closed story before it.
