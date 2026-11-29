// Loads .env.local and .env for scripts, the way Next.js does for the
// app. Import it first. Variables that are already set win.
import { existsSync } from 'node:fs'

for (const file of ['.env.local', '.env']) {
  if (existsSync(file)) process.loadEnvFile(file)
}
