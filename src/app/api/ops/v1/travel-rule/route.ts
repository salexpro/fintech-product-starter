import { TRAVEL_RULE_DECIDE_PERMISSION } from '~domain/travel-rule/ops-gate'
import { listTravelRuleContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { listTravelRule } from '~server/travel-rule/ops'

export const GET = defineRoute(listTravelRuleContract)(
  async ({ db, permissions, query, session }) => ({
    status: 200,
    body: await listTravelRule(db, {
      filter: query.state,
      cursor: query.cursor,
      limit: query.limit,
      viewerId: session.user.id,
      mayDecide: permissions.includes(TRAVEL_RULE_DECIDE_PERMISSION),
    }),
  })
)
