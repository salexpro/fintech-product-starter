import { capabilitiesOf } from '~server/eligibility'
import { getCapabilitiesContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(getCapabilitiesContract)(
  async ({ db, session }) => ({
    status: 200,
    body: { capabilities: await capabilitiesOf(db, session) },
  })
)
