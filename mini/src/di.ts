import { META, readMetadata, type AbstractType, type Type } from './metadata'

/**
 * Lifetime of a provider:
 * - `root`      one instance per application
 * - `scoped`    one instance per child injector (a request, a session, a job)
 * - `transient` a new instance on every injection
 */
export type Scope = 'root' | 'scoped' | 'transient'

export class InjectionToken<T> {
  declare readonly __type?: T
  constructor(readonly description: string, readonly options?: { factory?: () => T, scope?: Scope }) {}
  toString() {
    return `InjectionToken(${this.description})`
  }
}

export type ProviderToken<T> = Type<T> | AbstractType<T> | InjectionToken<T>

interface BaseProvider<T> {
  provide: ProviderToken<T>
  scope?: Scope
  /** Collect every provider of this token into an array instead of the last one winning */
  multi?: boolean
}
export interface ClassProvider<T> extends BaseProvider<T> { useClass: Type<T> }
export interface ValueProvider<T> extends BaseProvider<T> { useValue: T }
export interface FactoryProvider<T> extends BaseProvider<T> { useFactory: () => T }
export interface ExistingProvider<T> extends BaseProvider<T> { useExisting: ProviderToken<T> }

export type Provider<T = unknown> =
  | Type<T>
  | ClassProvider<T>
  | ValueProvider<T>
  | FactoryProvider<T>
  | ExistingProvider<T>

export interface InjectableOptions {
  scope?: Scope
}

/** Marks a class as injectable. It resolves without being listed in any `providers` array. */
export function Injectable(options: InjectableOptions = {}) {
  return (_target: Type, context: ClassDecoratorContext) => {
    context.metadata[META.injectable] = { scope: options.scope ?? 'root' }
  }
}

/** Called when the injector that created the instance is destroyed */
export interface OnDestroy { onDestroy(): void | Promise<void> }

export class DependencyError extends Error {}

interface ProviderRecord {
  factory: (injector: Injector) => unknown
  scope: Scope
  multi: boolean
}

function tokenName(token: ProviderToken<unknown>): string {
  return typeof token === 'function' ? token.name : String(token)
}

/**
 * The injector currently constructing an object. `inject()` reads it, so
 * field initializers can pull dependencies without constructor metadata.
 */
let current: Injector | null = null

export function inject<T>(token: ProviderToken<T>): T
export function inject<T>(token: ProviderToken<T>, options: { optional: true }): T | null
export function inject<T>(token: ProviderToken<T>, options?: { optional?: boolean }): T | null {
  if (!current) {
    throw new DependencyError(`inject(${tokenName(token)}) must be called while an injector is constructing an object`)
  }
  return options?.optional ? current.get(token, { optional: true }) : current.get(token)
}

export function runInInjectionContext<R>(injector: Injector, fn: () => R): R {
  const previous = current
  current = injector
  try {
    return fn()
  } finally {
    current = previous
  }
}

/**
 * Hierarchical injector. Root singletons live on the injector that registered
 * them; scoped and transient providers are built by the injector asking for
 * them, so they can depend on that scope's providers.
 */
export class Injector {
  private readonly records = new Map<ProviderToken<unknown>, ProviderRecord[]>()
  private readonly instances = new Map<ProviderToken<unknown>, unknown>()
  private readonly resolving = new Set<ProviderToken<unknown>>()
  private readonly created: unknown[] = []
  private destroyed = false

  constructor(readonly parent: Injector | null = null) {}

  /** A child injector for one unit of work. Destroy it when the work is done. */
  createChild(...providers: Provider[]): Injector {
    return new Injector(this).provide(...providers)
  }

  provide(...providers: Provider[]): this {
    for (const provider of providers) {
      this.register(provider)
    }
    return this
  }

  has(token: ProviderToken<unknown>): boolean {
    return this.records.has(token) || (this.parent?.has(token) ?? false)
  }

  get<T>(token: ProviderToken<T>): T
  get<T>(token: ProviderToken<T>, options: { optional: true }): T | null
  get<T>(token: ProviderToken<T>, options?: { optional?: boolean }): T | null {
    if (this.destroyed) {
      throw new DependencyError(`Injector is destroyed, cannot resolve ${tokenName(token)}`)
    }

    const found = this.lookup(token)
    if (!found) {
      if (options?.optional) return null
      throw new DependencyError(`No provider for ${tokenName(token)}`)
    }

    if (found.owner !== this && found.scope === 'root') {
      return found.owner.get(token)
    }
    if (found.scope === 'scoped' && !this.parent) {
      throw new DependencyError(`${tokenName(token)} is scoped and can only be injected from a child injector`)
    }
    if (found.scope !== 'transient' && this.instances.has(token)) {
      return this.instances.get(token) as T
    }
    if (this.resolving.has(token)) {
      throw new DependencyError(`Circular dependency while resolving ${tokenName(token)}`)
    }

    this.resolving.add(token)
    try {
      const value = found.multi
        ? found.list.map(record => record.factory(this))
        : found.list[found.list.length - 1].factory(this)
      if (found.scope !== 'transient') {
        this.instances.set(token, value)
      }
      return value as T
    } finally {
      this.resolving.delete(token)
    }
  }

  /**
   * Instantiates a class in this injector's context without registering it.
   * Its field initializers may call `inject()`, and its `onDestroy` runs when
   * this injector is destroyed.
   */
  construct<T>(type: Type<T>, ...args: unknown[]): T {
    const instance = runInInjectionContext(this, () => new type(...args))
    this.created.push(instance)
    return instance
  }

  /** Runs `onDestroy` on everything this injector created, newest first */
  async destroy(): Promise<void> {
    if (this.destroyed) return
    this.destroyed = true
    for (const instance of this.created.reverse()) {
      await (instance as Partial<OnDestroy>).onDestroy?.()
    }
    this.instances.clear()
    this.created.length = 0
  }

  private register(provider: Provider) {
    if (typeof provider === 'function') {
      const scope = readMetadata<InjectableOptions>(provider, META.injectable)?.scope ?? 'root'
      this.addRecord(provider, { factory: injector => injector.construct(provider), scope, multi: false })
      return
    }

    let factory: ProviderRecord['factory']
    if ('useValue' in provider) {
      factory = () => provider.useValue
    } else if ('useClass' in provider) {
      factory = injector => injector.construct(provider.useClass)
    } else if ('useFactory' in provider) {
      factory = injector => runInInjectionContext(injector, provider.useFactory)
    } else {
      factory = injector => injector.get(provider.useExisting)
    }
    this.addRecord(provider.provide, { factory, scope: provider.scope ?? 'root', multi: provider.multi ?? false })
  }

  private addRecord(token: ProviderToken<unknown>, record: ProviderRecord) {
    const list = this.records.get(token)
    if (record.multi && list) {
      list.push(record)
    } else {
      this.records.set(token, [record])
    }
  }

  /**
   * Finds the provider records for a token, walking up to the root.
   * `@Injectable` classes and tokens with a factory register lazily on the root.
   */
  private lookup(token: ProviderToken<unknown>): { owner: Injector, list: ProviderRecord[], scope: Scope, multi: boolean } | null {
    const list = this.records.get(token)
    if (list) {
      return { owner: this, list, scope: list[0].scope, multi: list[0].multi }
    }
    if (this.parent) {
      return this.parent.lookup(token)
    }
    if (token instanceof InjectionToken && token.options?.factory) {
      this.register({ provide: token, useFactory: token.options.factory, scope: token.options.scope })
      return this.lookup(token)
    }
    if (typeof token === 'function' && readMetadata(token, META.injectable)) {
      this.register(token as Type)
      return this.lookup(token)
    }
    return null
  }
}
