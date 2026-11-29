import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const path = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url))

export default defineConfig({
  // Compiles JSX for both projects (tsconfig keeps it for Next.js)
  plugins: [react()],
  resolve: {
    alias: [
      // The ~ aliases from tsconfig.paths.json
      { find: /^~icons\/(.*)$/, replacement: path('./src/assets/icons/$1') },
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
          include: ['src/**/*.test.ts', 'packages/**/*.test.ts'],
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
    ],
  },
})
