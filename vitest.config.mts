import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { configDefaults, defineConfig } from 'vitest/config'

const path = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url))

const integrationTests = 'src/**/*.integration.test.ts'

export default defineConfig({
  // Compiles JSX for both projects (tsconfig keeps it for Next.js)
  plugins: [react()],
  resolve: {
    alias: [
      // The ~ aliases from tsconfig.paths.json
      { find: /^~icons\/(.*)$/, replacement: path('./src/assets/icons/$1') },
      { find: /^~test\/(.*)$/, replacement: path('./test/$1') },
      { find: /^~(.*)$/, replacement: path('./src/$1') },
      // Next.js swaps server-only for an empty module on the server; so do
      // the tests
      { find: 'server-only', replacement: path('./test/stubs/empty.ts') },
    ],
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: [
            'src/**/*.test.ts',
            'packages/**/*.test.ts',
            'scripts/**/*.test.ts',
            // The settings of the end-to-end tests. Their specs are
            // *.spec.ts and run in Playwright (pnpm test:e2e).
            'test/e2e/**/*.test.ts',
          ],
          exclude: [...configDefaults.exclude, integrationTests],
        },
      },
      {
        extends: true,
        test: {
          name: 'components',
          environment: 'happy-dom',
          include: ['src/**/*.test.tsx', 'packages/**/*.test.tsx'],
          setupFiles: ['./test/setup/components.ts'],
        },
      },
      {
        // Against a real Postgres 17. The global setup starts one
        // container and migrates a template database; each file clones
        // it (test/setup/test-db.ts). Run with pnpm test:integration.
        extends: true,
        test: {
          name: 'integration',
          environment: 'node',
          include: [integrationTests],
          globalSetup: ['./test/setup/integration.global.ts'],
          testTimeout: 30_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
})
