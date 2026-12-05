import { siteConfig } from '~lib/site'
import { demoMode } from '~server/demo/mode'
import { serverEnv } from '~server/env'
import { getVersionContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(getVersionContract)(async () => ({
  status: 200,
  body: {
    name: siteConfig.name,
    version: siteConfig.version,
    commit: serverEnv().VERCEL_GIT_COMMIT_SHA ?? null,
    demo: demoMode(),
  },
}))
