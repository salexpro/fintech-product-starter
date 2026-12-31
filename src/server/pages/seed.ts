import 'server-only'

import {
  dehydrate,
  QueryClient,
  type DehydratedState,
} from '@tanstack/react-query'

import type { paths } from '~lib/api/schema.gen'
import { describeError, stackFrames } from '~server/describe-error'
import { OrderRefusedError } from '~server/orders/errors'

/** The paths of the API that can be read. */
export type ReadPath = {
  [Path in keyof paths]: paths[Path] extends { get: { responses: object } }
    ? Path
    : never
}[keyof paths]

/** What a read of this path answers. */
export type AnswerOf<Path extends ReadPath> = paths[Path] extends {
  get: { responses: { 200: { content: { 'application/json': infer Body } } } }
}
  ? Body
  : never

/** What a read of this path is asked with: its path and query parameters. */
export interface Asked {
  params?: {
    path?: Record<string, string>
    query?: Record<string, string | number>
  }
}

export interface Seed {
  queryKey: readonly unknown[]
  data: unknown
}

/**
 * An answer of the API that the page has read on the server already. The
 * key is the one the typed client gives the same question
 * (`$api.queryOptions`), so a component that asks it finds the answer.
 */
export function answered<Path extends ReadPath>(
  path: Path,
  asked: Asked,
  data: AnswerOf<Path>
): Seed {
  return { queryKey: ['get', path, asked], data }
}

/**
 * The same for an answer still to be read. One that cannot be read is left
 * out, so it takes only its own card from the page and never the whole app:
 * the card then finds no answer here, asks the API, and says so itself when
 * that fails too. So is one that is not there (null).
 *
 * To have no price for a while is no fault. Everything else is logged.
 */
export async function seedOf<Path extends ReadPath>(
  path: Path,
  asked: Asked,
  read: () => Promise<AnswerOf<Path> | null>
): Promise<Seed | null> {
  try {
    const answer = await read()
    return answer && answered(path, asked, answer)
  } catch (error) {
    if (!(error instanceof OrderRefusedError)) {
      console.error(
        JSON.stringify({
          event: 'page.seed.failed',
          path,
          error: describeError(error),
          stack: stackFrames(error),
        })
      )
    }
    return null
  }
}

/**
 * The state for a HydrationBoundary around the parts of a page. What they
 * ask for first is there from the first paint, in the server's HTML too,
 * so nothing loads and nothing moves. From then on they ask the API as
 * they always do. The parts of the console are drawn in the browser
 * (InBrowser), so there it is in the data of the page and not in its HTML.
 */
export async function seededState(
  seeds: readonly (Seed | null | Promise<Seed | null>)[]
): Promise<DehydratedState> {
  const client = new QueryClient()
  for (const seed of await Promise.all(seeds)) {
    if (seed) client.setQueryData(seed.queryKey, seed.data)
  }
  return dehydrate(client)
}
