'use client'

import { usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useMemo } from 'react'
import type { z } from 'zod'

/**
 * Filters kept in the query string, so a list can be shared as a link,
 * survives a reload, and Back and Forward step through the filters a
 * person chose.
 *
 *     // Once, next to the screen, not inside the component
 *     const transferFilters = defineUrlState({
 *       state: z.enum(['parked', 'failed', 'all']).default('parked'),
 *       reference: z.string().trim().max(80).default(''),
 *     })
 *
 *     const filters = useUrlState(transferFilters)
 *     filters.values.state      // 'parked' when the URL says nothing
 *     filters.set({ state: 'failed' })
 *     filters.setCursor(page.nextCursor)
 *
 * - Each field is a zod schema with a default, of text or a number. A
 *   value equal to its default is left out of the URL, so the plain
 *   path is the default list. A yes or no filter is a string enum.
 * - A value the schema refuses, from an old link or a hand edit, is
 *   read as the default. The screen never breaks on a bad URL.
 * - The page cursor lives under `cursor`. Changing a filter drops it,
 *   since a cursor belongs to one list.
 * - Every change is a new history entry, and the values are read from
 *   the URL, so Back and Forward work. A change that leaves the URL as
 *   it is adds no entry, however often it is made.
 *
 * Parameters the definition does not name are left as they are.
 */

/**
 * What a field can hold. It is written to the URL as text, and read
 * back through the field's schema. True or false cannot make that trip
 * (z.coerce.boolean reads "false" as true, and z.boolean refuses text),
 * so a yes or no filter is a string enum: z.enum(['yes', 'no']).
 */
export type UrlValue = string | number

/** A field: a schema that reads the text of the URL and has a default. */
export type UrlField = z.ZodType<UrlValue>

export type UrlShape = Record<string, UrlField>

export type UrlValues<Shape extends UrlShape> = {
  [Key in keyof Shape]: z.output<Shape[Key]>
}

/** The parameter that holds the page cursor. */
export const CURSOR_PARAM = 'cursor'

export interface UrlStateDefinition<Shape extends UrlShape> {
  shape: Shape
  defaults: UrlValues<Shape>
}

/** What a list reads its query from: the URL's search parameters. */
export interface SearchParamsLike {
  get(name: string): string | null
  toString(): string
}

export class UrlStateError extends Error {
  override name = 'UrlStateError'
}

/**
 * Declares the fields of a screen's URL state. It checks the fields
 * once, when the module loads: each needs a default, and none may be
 * called `cursor`.
 */
export function defineUrlState<Shape extends UrlShape>(
  shape: Shape
): UrlStateDefinition<Shape> {
  const defaults: Record<string, UrlValue> = {}
  for (const [key, field] of Object.entries(shape)) {
    if (key === CURSOR_PARAM) {
      throw new UrlStateError(`"${CURSOR_PARAM}" is kept for the page cursor`)
    }
    const parsed = field.safeParse(undefined)
    if (!parsed.success) {
      throw new UrlStateError(`The field "${key}" needs a default`)
    }
    if (typeof parsed.data !== 'string' && typeof parsed.data !== 'number') {
      throw new UrlStateError(
        `The field "${key}" holds text or a number. For yes or no, use a string enum`
      )
    }
    defaults[key] = parsed.data
  }
  return { shape, defaults: defaults as UrlValues<Shape> }
}

export interface UrlStateSnapshot<Shape extends UrlShape> {
  values: UrlValues<Shape>
  /** The cursor of the page shown, or null for the first page. */
  cursor: string | null
}

/** The values a URL holds, each one checked, and the page cursor. */
export function readUrlState<Shape extends UrlShape>(
  definition: UrlStateDefinition<Shape>,
  params: SearchParamsLike | null
): UrlStateSnapshot<Shape> {
  const values: Record<string, UrlValue> = {}
  for (const [key, field] of Object.entries(definition.shape)) {
    const text = params?.get(key) ?? null
    const parsed = text === null ? null : field.safeParse(text)
    values[key] = parsed?.success
      ? parsed.data
      : definition.defaults[key as keyof Shape]
  }
  const cursor = params?.get(CURSOR_PARAM) || null
  return { values: values as UrlValues<Shape>, cursor }
}

const sameValue = (a: UrlValue, b: UrlValue) => String(a) === String(b)

/**
 * The query string after a change, without the `?`. A changed filter
 * drops the cursor, unless the change names a cursor itself.
 */
export function writeUrlState<Shape extends UrlShape>(
  definition: UrlStateDefinition<Shape>,
  params: SearchParamsLike | null,
  change: {
    values?: Partial<UrlValues<Shape>>
    cursor?: string | null
  }
): string {
  const next = new URLSearchParams(params?.toString() ?? '')
  const current = readUrlState(definition, params)
  let filterChanged = false

  for (const [key, value] of Object.entries(change.values ?? {})) {
    if (!(key in definition.shape) || value === undefined) continue
    const shown = current.values[key as keyof Shape]
    if (!sameValue(value as UrlValue, shown)) filterChanged = true
    if (sameValue(value as UrlValue, definition.defaults[key as keyof Shape])) {
      next.delete(key)
    } else {
      next.set(key, String(value))
    }
  }

  if (change.cursor !== undefined) {
    if (change.cursor) next.set(CURSOR_PARAM, change.cursor)
    else next.delete(CURSOR_PARAM)
  } else if (filterChanged) {
    next.delete(CURSOR_PARAM)
  }

  return next.toString()
}

export interface UrlState<
  Shape extends UrlShape,
> extends UrlStateSnapshot<Shape> {
  /** Changes some filters, and goes back to the first page. */
  set(values: Partial<UrlValues<Shape>>): void
  /** Moves to the page that starts after this cursor, or to the first. */
  setCursor(cursor: string | null): void
  /** Every filter back to its default, on the first page. */
  reset(): void
  /** Whether any filter differs from its default. */
  filtered: boolean
  /** The fields and their defaults, for a control that checks a value. */
  definition: UrlStateDefinition<Shape>
}

/**
 * The URL state of a screen. Pass a definition made once with
 * defineUrlState, outside the component.
 */
export function useUrlState<Shape extends UrlShape>(
  definition: UrlStateDefinition<Shape>
): UrlState<Shape> {
  const params = useSearchParams()
  const pathname = usePathname()
  const snapshot = useMemo(
    () => readUrlState(definition, params),
    [definition, params]
  )

  /**
   * The query string as the address bar has it now. A write starts from
   * this, not from the params of the last render: the router shows a
   * pushState a moment later, and two calls before it does, such as a
   * tab chosen on the press and again on the focus that follows, would
   * otherwise both start from the old URL.
   */
  const current = useCallback(
    (): SearchParamsLike =>
      typeof window === 'undefined'
        ? (params ?? new URLSearchParams())
        : new URLSearchParams(window.location.search),
    [params]
  )

  const go = useCallback(
    (search: string) => {
      // The same URL again is no change, and no entry
      if (search === current().toString()) return
      const path = pathname ?? window.location.pathname
      // A new entry, so Back returns to the filters before. Next.js
      // follows a pushState of its own accord and updates
      // useSearchParams, without asking the server for the page again.
      window.history.pushState(
        null,
        '',
        `${path}${search ? `?${search}` : ''}${window.location.hash}`
      )
    },
    [current, pathname]
  )

  const set = useCallback(
    (values: Partial<UrlValues<Shape>>) =>
      go(writeUrlState(definition, current(), { values })),
    [current, definition, go]
  )
  const setCursor = useCallback(
    (cursor: string | null) =>
      go(writeUrlState(definition, current(), { cursor })),
    [current, definition, go]
  )
  const reset = useCallback(
    () =>
      go(
        writeUrlState(definition, current(), {
          values: definition.defaults,
          cursor: null,
        })
      ),
    [current, definition, go]
  )

  const filtered = Object.keys(definition.shape).some(
    (key) =>
      !sameValue(
        snapshot.values[key as keyof Shape],
        definition.defaults[key as keyof Shape]
      )
  )

  return { ...snapshot, set, setCursor, reset, filtered, definition }
}
