import 'server-only'

import { headers } from 'next/headers'

import type { RouteContext } from '~server/http/define-route'
import { withoutKicks } from '~server/work/quiet'

import {
  seedOf,
  type AnswerOf,
  type Asked,
  type ReadPath,
  type Seed,
} from './seed'

type Route = (request: Request, context: RouteContext) => Promise<Response>

/** The address a path stands for, with its parameters in place. */
function addressOf(path: string, { params }: Asked): URL {
  const filled = path.replace(/\{(\w+)\}/g, (_, name: string) =>
    encodeURIComponent(params?.path?.[name] ?? '')
  )
  // Only the path and the query are read from it
  const url = new URL(filled, 'http://page.invalid')
  for (const [name, value] of Object.entries(params?.query ?? {})) {
    url.searchParams.set(name, String(value))
  }
  return url
}

/**
 * Asks a read route of the API for the person who looks at this page, as
 * their browser would: with their cookies, and through every check the route
 * has. So a page can bring its data along and cannot show what the API would
 * not. The answer is null when there is no such record, when it is not for
 * them, or when they have asked too often.
 *
 * Not for a route that writes down who looked, nor for one that can take
 * long: a page is also drawn for somebody who only stops at a link to it
 * (docs/adr/0028-a-page-brings-its-data.md).
 */
async function ask<Path extends ReadPath>(
  route: Route,
  path: Path,
  asked: Asked,
  asker: Headers
): Promise<AnswerOf<Path> | null> {
  const response = await withoutKicks(() =>
    route(new Request(addressOf(path, asked), { headers: asker }), {
      params: Promise.resolve(asked.params?.path ?? {}),
    })
  )
  if (response.ok) return (await response.json()) as AnswerOf<Path>
  // The screen has words of its own for these, once it has asked
  if ([401, 403, 404, 422, 429].includes(response.status)) return null
  throw new Error(`${path} answered ${response.status}`)
}

/**
 * What a component of the page asks the API first, read on the server. For a
 * query with a key of its own, or one that keeps the answer in another shape,
 * `as` says how it is kept.
 */
export async function asks<Path extends ReadPath>(
  route: Route,
  path: Path,
  asked: Asked = {},
  as?: (answer: AnswerOf<Path>) => Seed
): Promise<Seed | null> {
  // Outside of what may fail: with this Next.js learns that the page is made
  // for each request
  const asker = await headers()
  const seed = await seedOf(path, asked, () => ask(route, path, asked, asker))
  if (!seed || !as) return seed
  return as(seed.data as AnswerOf<Path>)
}

/** The first page of a list that grows with "Show more" (useInfiniteQuery). */
export const firstPage =
  (queryKey: readonly unknown[]) =>
  (page: unknown): Seed => ({
    queryKey,
    data: { pages: [page], pageParams: [null] },
  })
