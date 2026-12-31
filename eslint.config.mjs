import { defineConfig, globalIgnores } from 'eslint/config'
import {
  fixupConfigRules,
  fixupPluginRules,
  includeIgnoreFile,
} from '@eslint/compat'
import eslint from '@eslint/js'
import nextPlugin from '@next/eslint-plugin-next'
import eslintConfigPrettier from 'eslint-config-prettier'
import jsxA11y from 'eslint-plugin-jsx-a11y'
import reactPlugin from 'eslint-plugin-react'
import hooksPlugin from 'eslint-plugin-react-hooks'
import storybook from 'eslint-plugin-storybook'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { fileURLToPath } from 'node:url'

// Layer boundaries (see docs/adr/0001 and the README):
//
//   src/domain  pure TypeScript. It imports itself, zod and @noble/hashes,
//               nothing else.
//   src/lib     code that may run in the browser. It never imports
//               src/server.
//   src/server  may import both.
//
// And one more seam (docs/adr/0008): the auth provider's packages are
// imported in src/server/auth and in the one browser file that talks to
// its endpoints. Everything else goes through the AuthAdapter.
//
// src/layers.test.ts checks the same rules by reading the files, in case
// a file ever falls outside these globs.
const serverOnly = {
  group: [
    '~server',
    '~server/**',
    '**/server',
    '**/server/**',
    'server-only',
    'drizzle-orm',
    'drizzle-orm/**',
    'drizzle-kit',
    'pg',
  ],
  message:
    'This layer cannot import server code, the database client or its driver.',
}

const authProviderOnly = {
  // A regex, so that a path such as ~server/auth/better-auth does not
  // count as the package
  regex: '^(@better-auth/|better-auth(/|$))',
  message:
    'Only src/server/auth and src/lib/auth/better-auth-client.ts import Better Auth. Use the AuthAdapter.',
}

const domainPatterns = [
  serverOnly,
  authProviderOnly,
  {
    group: [
      '~lib',
      '~lib/**',
      '~components/**',
      '~app/**',
      '**/lib/**',
      '**/components/**',
      '**/app/**',
      '@acme/*',
    ],
    message: 'src/domain cannot import from the app, src/lib or the UI kit.',
  },
  {
    group: [
      'next',
      'next/**',
      'react',
      'react/**',
      'react-dom',
      'react-dom/**',
    ],
    message: 'src/domain is framework free: no Next.js and no React.',
  },
]

const nodeBuiltins = {
  group: ['node:*'],
  message:
    'src/domain is pure: no Node modules. Pass what you need in as an argument.',
}

export default defineConfig(
  includeIgnoreFile(fileURLToPath(new URL('.gitignore', import.meta.url))),
  globalIgnores(['.next/', 'next-env.d.ts', 'coverage/']),
  {
    files: ['**/*.{js,mjs,cjs,jsx,ts,tsx}'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
  },
  eslint.configs.recommended,
  tseslint.configs.recommended,
  // eslint-plugin-react still calls context APIs that ESLint 10 removed
  fixupConfigRules(reactPlugin.configs.flat.recommended),
  {
    plugins: {
      react: fixupPluginRules(reactPlugin),
    },
    rules: {
      ...reactPlugin.configs['jsx-runtime'].rules,
    },
    settings: {
      react: {
        version: 'detect',
      },
    },
  },
  {
    files: ['**/*.{js,mjs,cjs,jsx,ts,tsx}'],
    plugins: {
      'react-hooks': hooksPlugin,
    },
    rules: hooksPlugin.configs.recommended.rules,
  },
  jsxA11y.flatConfigs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,jsx,ts,tsx}'],
    plugins: {
      '@next/next': nextPlugin,
    },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
    },
  },
  storybook.configs['flat/recommended'],
  {
    files: ['src/domain/**/*.{ts,tsx}'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [...domainPatterns, nodeBuiltins] },
      ],
    },
  },
  {
    // Tests of the domain may read files and use node:crypto as a
    // reference, but stay inside the layer otherwise.
    files: ['src/domain/**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: domainPatterns }],
    },
  },
  {
    files: ['src/lib/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [serverOnly, authProviderOnly] },
      ],
    },
  },
  {
    files: ['src/lib/auth/better-auth-client.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [serverOnly] }],
    },
  },
  {
    files: [
      'src/app/**/*.{ts,tsx}',
      'src/components/**/*.{ts,tsx}',
      'src/server/**/*.{ts,tsx}',
      'src/*.{ts,tsx}',
      'scripts/**/*.ts',
    ],
    ignores: ['src/server/auth/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [authProviderOnly] }],
    },
  },
  eslintConfigPrettier,
  {
    // Written by `pnpm api:generate`. The names follow the OpenAPI
    // document, not this repo's conventions.
    files: ['**/*.gen.ts'],
    rules: { '@typescript-eslint/naming-convention': 'off' },
  },
  {
    ignores: ['**/*.gen.ts'],
    rules: {
      'jsx-a11y/anchor-is-valid': [
        'error',
        {
          components: ['Link'],
          specialLink: ['hrefLeft', 'hrefRight'],
          aspects: ['invalidHref', 'preferButton'],
        },
      ],

      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': 'warn',
      'react/prop-types': 0,
      'react/no-unescaped-entities': 0,
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': false,
        },
      ],

      '@typescript-eslint/naming-convention': [
        'warn',
        {
          selector: 'variable',
          format: ['camelCase', 'UPPER_CASE', 'PascalCase', 'snake_case'],
        },
        {
          selector: 'parameter',
          format: ['camelCase', 'PascalCase'],
          leadingUnderscore: 'allow',
        },
        {
          selector: 'memberLike',
          modifiers: ['private'],
          format: ['camelCase', 'PascalCase'],
          leadingUnderscore: 'require',
        },
        {
          selector: 'typeLike',
          format: ['PascalCase'],
        },
      ],

      'id-match': [
        'error',
        '^[a-zA-Z0-9_$]*$',
        {
          properties: true,
          onlyDeclarations: false,
        },
      ],
    },
  }
)
