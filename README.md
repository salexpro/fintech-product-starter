# Fintech Product Starter

A Next.js starter for fintech products, with money movement, compliance
and security worked out from the first commit.

> **Work in progress:** being rebuilt into a fintech product starter.
> Version 0.1 lays the foundation. The money core, auth and product flows
> come next, and this README grows with them.

## Quickstart

You need Node 24 and pnpm 10 (`corepack enable` sets up the pinned pnpm).

```bash
pnpm i
pnpm dev
```

Open http://localhost:3000. Copy `.env.example` to `.env.local` to change
settings; the defaults work for local development.

## Scripts

| Script                 | What it does                                        |
| ---------------------- | --------------------------------------------------- |
| `pnpm dev`             | Runs the app in development mode                    |
| `pnpm build`           | Builds the app for production                       |
| `pnpm start`           | Serves the production build                         |
| `pnpm storybook`       | Runs Storybook for the UI kit on port 6006          |
| `pnpm build-storybook` | Builds Storybook as a static site                   |
| `pnpm lint`            | Runs ESLint                                         |
| `pnpm typecheck`       | Checks types in the app and the packages            |
| `pnpm test`            | Runs the unit and component tests once              |
| `pnpm test:watch`      | Runs the tests on every change                      |
| `pnpm format`          | Formats the code with Prettier                      |
| `pnpm check`           | Lint, typecheck and tests, as CI runs them          |
| `pnpm leak-scan`       | Checks files and commits against a private denylist |
| `pnpm analyze`         | Opens the production bundle analyzer                |

## Layout

- `src/app`: the Next.js app. Marketing pages sit in `(marketing)`.
- `packages/design-tokens`: colour, type, radius, shadow and motion
  tokens for Tailwind CSS v4, with light and dark themes.
- `packages/ui`: the component kit, one folder per component with its
  stories. See its [README](packages/ui/README.md) for the conventions.

## License

[MIT](LICENSE)
