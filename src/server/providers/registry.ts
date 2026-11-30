import 'server-only'

import { serverEnv } from '~server/env'

import {
  PROVIDER_ADAPTERS,
  PROVIDER_ENV,
  type ProviderAdapterName,
  type ProviderKind,
} from './kinds'

/** One factory for every adapter name the kind lists. No more, no fewer. */
export type ProviderFactories<Kind extends ProviderKind, Port> = {
  readonly [Name in ProviderAdapterName<Kind>]: () => Port
}

export interface ProviderOptions {
  /**
   * Which adapter to use, by name. Defaults to the kind's environment
   * variable, read through the checked environment. Tests pass their
   * own.
   */
  select?: () => string
}

/** A kind of provider, wired: ask it for the adapter and call the port. */
export interface ProviderHandle<Kind extends ProviderKind, Port> {
  readonly kind: Kind
  /** The names this kind can be set to. */
  readonly adapters: readonly ProviderAdapterName<Kind>[]
  /** The name of the adapter in use. */
  selected(): ProviderAdapterName<Kind>
  /**
   * The adapter in use. It is built the first time it is asked for and
   * kept, so a module that only imports a provider opens no connection
   * and reads no credential.
   */
  get(): Port
  /**
   * Puts another adapter in place of the selected one, or takes it out
   * again with `undefined`. For tests. The app never calls it.
   */
  override(adapter: Port | undefined): void
}

/** A provider was declared in a way that cannot work. Thrown at load. */
export class ProviderDefinitionError extends Error {
  override name = 'ProviderDefinitionError'
}

/**
 * Wires one kind of provider: a factory per adapter, of which the
 * environment picks one.
 *
 *   export const kycProvider = defineProvider<'kyc', KycPort>('kyc', {
 *     mock: () => createMockKyc(),
 *   })
 *
 *   const result = await kycProvider.get().startCheck(...)
 *
 * Name the port in the call, as above. Left to inference, the handle
 * would have the type of the mock and callers could reach into it.
 *
 * The factories have to match the names in PROVIDER_ADAPTERS for the
 * kind. TypeScript refuses a missing one, and this function refuses an
 * extra one when the module loads. The environment check accepts those
 * same names only, so `get` never meets a name without a factory.
 */
export function defineProvider<Kind extends ProviderKind, Port>(
  kind: Kind,
  factories: ProviderFactories<Kind, Port>,
  options: ProviderOptions = {}
): ProviderHandle<Kind, Port> {
  const names = [...PROVIDER_ADAPTERS[kind]] as ProviderAdapterName<Kind>[]
  const builders = factories as Record<string, (() => Port) | undefined>

  const given = Object.keys(builders).sort()
  if (given.join() !== [...names].sort().join()) {
    throw new ProviderDefinitionError(
      `${kind}: the adapters ${given.join(', ') || '(none)'} do not match the names in PROVIDER_ADAPTERS: ${names.join(', ')}`
    )
  }

  const select = options.select ?? (() => serverEnv()[PROVIDER_ENV[kind]])
  const built = new Map<string, Port>()
  let replacement: { adapter: Port } | undefined

  const selected = (): ProviderAdapterName<Kind> => {
    const name = select()
    if (!(names as string[]).includes(name)) {
      // The environment check allows only listed names, so this is a
      // `select` of a test or a caller that went around the check
      throw new ProviderDefinitionError(
        `${kind}: there is no adapter named ${name}. Known: ${names.join(', ')}`
      )
    }
    return name as ProviderAdapterName<Kind>
  }

  return {
    kind,
    adapters: Object.freeze(names),
    selected,
    get() {
      if (replacement) return replacement.adapter
      const name = selected()
      if (!built.has(name)) built.set(name, builders[name]!())
      return built.get(name) as Port
    },
    override(adapter) {
      replacement = adapter === undefined ? undefined : { adapter }
    },
  }
}
