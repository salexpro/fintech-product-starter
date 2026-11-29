import { rolesByUser } from '~server/authz/roles'
import { listUsersContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(listUsersContract)(async ({ auth, db }) => {
  const users = await auth.users.list(db, { limit: 200 })
  const roles = await rolesByUser(
    db,
    users.map((user) => user.id)
  )
  return {
    status: 200,
    body: {
      users: users.map((user) => ({
        ...user,
        roles: roles.get(user.id) ?? [],
      })),
    },
  }
})
