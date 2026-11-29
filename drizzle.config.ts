import { existsSync } from 'node:fs'
import { defineConfig } from 'drizzle-kit'

// drizzle-kit does not read .env.local on its own
if (existsSync('.env.local')) process.loadEnvFile('.env.local')

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/server/db/schema/index.ts',
  out: './src/server/db/migrations',
  dbCredentials: {
    // Only db:studio connects. db:generate compares the schema files
    // with the last snapshot and needs no database.
    url: process.env.DATABASE_URL ?? 'postgres://acme:acme@localhost:5432/acme',
  },
  strict: true,
  verbose: true,
})
