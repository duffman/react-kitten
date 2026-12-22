import { Injector, runInInjectionContext, type Provider } from './di'
import { META, readMetadata, type Type } from './metadata'
import { resolveModules, type ModuleOptions } from './module'
import type { EventInterceptor, Plugin, PluginContext } from './plugin'

export interface ApplicationOptions extends ModuleOptions {
  name?: string
}

export interface RunArgs {
  args: string[]
  env: Record<string, string | undefined>
}

export interface AppEvent<D = unknown> {
  name: string
  data: D
  timestamp: number
}

/** Hooks an `@Application` class may implement */
export interface ApplicationHooks {
  onCreate?(args: RunArgs): void | Promise<void>
  onDestroy?(): void | Promise<void>
  /** Every emitted event, after the interceptors and before `on()` listeners */
  onEvent?(event: AppEvent): void | Promise<void>
  /** Errors thrown while handling events. Without this hook, `emit()` rejects. */
  onException?(error: unknown, event: AppEvent): void | Promise<void>
}

/**
 * Marks the application class. It is also the root module, so it accepts
 * `imports`, `providers` and `plugins` like `@Module`.
 */
export function Application(options: ApplicationOptions = {}) {
  return (_target: Type, context: ClassDecoratorContext) => {
    context.metadata[META.module] = options
    context.metadata[META.application] = options
  }
}

export type AppState = 'created' | 'starting' | 'running' | 'stopping' | 'stopped'

export type EventListener<D = unknown> = (event: AppEvent<D>) => void | Promise<void>

export interface CreateOptions {
  /** Extra plugins, installed after those declared by modules */
  plugins?: Plugin[]
  /** Extra root providers, registered after module providers (so they override them) */
  providers?: Provider[]
  args?: string[]
  env?: Record<string, string | undefined>
}

/** A running application: its root injector, its instance and its event bus */
export class MiniApp<A extends object = object> {
  readonly injector = new Injector()
  readonly options: ApplicationOptions
  readonly plugins: Plugin[] = []
  instance!: A & ApplicationHooks

  #state: AppState = 'created'
  #interceptors: EventInterceptor[] = []
  #listeners = new Map<string, Set<EventListener>>()
  #modules: unknown[] = []

  constructor(readonly appClass: Type<A>, readonly createOptions: CreateOptions = {}) {
    const options = readMetadata<ApplicationOptions>(appClass, META.application)
    if (!options) {
      throw new Error(`${appClass.name} is not decorated with @Application`)
    }
    this.options = options
  }

  get name(): string {
    return this.options.name ?? this.appClass.name
  }

  get state(): AppState {
    return this.#state
  }

  async start(): Promise<this> {
    if (this.#state !== 'created') return this
    this.#state = 'starting'

    this.injector.provide({ provide: MiniApp, useValue: this })
    const modules = resolveModules(this.appClass)
    for (const module of modules) {
      this.injector.provide(...module.providers)
    }
    this.injector.provide(...(this.createOptions.providers ?? []))

    for (const module of modules) {
      if (module.type === this.appClass) continue
      const instance = this.injector.construct(module.type)
      this.#modules.push(instance)
      await (instance as { onModuleInit?(): unknown }).onModuleInit?.()
    }

    const context: PluginContext = {
      app: this,
      injector: this.injector,
      provide: (...providers) => { this.injector.provide(...providers) },
      intercept: interceptor => { this.#interceptors.push(interceptor) },
    }
    for (const plugin of [...modules.flatMap(m => m.plugins), ...(this.createOptions.plugins ?? [])]) {
      await plugin.setup?.(context)
      this.plugins.push(plugin)
    }

    // Not `construct()`: the injector would call `onDestroy` a second time
    this.instance = runInInjectionContext(this.injector, () => new this.appClass())
    await this.instance.onCreate?.({
      args: this.createOptions.args ?? Bun.argv.slice(2),
      env: this.createOptions.env ?? process.env,
    })
    for (const plugin of this.plugins) {
      await plugin.onStart?.(this)
    }

    this.#state = 'running'
    return this
  }

  /** Subscribes to an event; `'*'` receives every event. Returns an unsubscribe function. */
  on<D = unknown>(name: string, listener: EventListener<D>): () => void {
    let set = this.#listeners.get(name)
    if (!set) this.#listeners.set(name, set = new Set())
    set.add(listener as EventListener)
    return () => { set.delete(listener as EventListener) }
  }

  /** Sends an event through the interceptors, `onEvent` and the `on()` listeners */
  async emit<D = unknown>(name: string, data?: D): Promise<void> {
    if (this.#state !== 'running') {
      throw new Error(`Cannot emit "${name}": ${this.name} is ${this.#state}`)
    }
    const event: AppEvent = { name, data, timestamp: Date.now() }

    const deliver = async () => {
      await this.instance.onEvent?.(event)
      const listeners = [...(this.#listeners.get(name) ?? []), ...(this.#listeners.get('*') ?? [])]
      for (const listener of listeners) {
        await listener(event)
      }
    }
    const run = async (index: number): Promise<void> => {
      const interceptor = this.#interceptors[index]
      if (!interceptor) return deliver()
      await interceptor(event, () => run(index + 1))
    }

    try {
      await run(0)
    } catch (error) {
      if (!this.instance.onException) throw error
      await this.instance.onException(error, event)
    }
  }

  /** Stops plugins, the application instance and modules, then destroys the injector */
  async stop(): Promise<void> {
    if (this.#state !== 'running' && this.#state !== 'starting') return
    this.#state = 'stopping'
    for (const plugin of [...this.plugins].reverse()) {
      await plugin.onStop?.(this)
    }
    await this.instance?.onDestroy?.()
    for (const module of [...this.#modules].reverse()) {
      await (module as { onModuleDestroy?(): unknown }).onModuleDestroy?.()
    }
    await this.injector.destroy()
    this.#listeners.clear()
    this.#state = 'stopped'
  }
}

function isPlugin(value: Plugin | CreateOptions): value is Plugin {
  return typeof (value as Plugin).name === 'string'
}

export const Mini = {
  /**
   * Creates and starts an application. Plugins and option objects may be
   * passed in any order after the class.
   *
   * ```ts
   * const app = await Mini.create(MyApp, http({ port: 3000 }))
   * ```
   */
  async create<A extends object>(appClass: Type<A>, ...extras: (Plugin | CreateOptions)[]): Promise<MiniApp<A>> {
    const options = Object.assign({}, ...extras.filter(e => !isPlugin(e))) as CreateOptions
    options.plugins = [...(options.plugins ?? []), ...extras.filter(isPlugin)]
    return new MiniApp(appClass, options).start()
  },

  /** Like `create`, and also stops the application on SIGINT / SIGTERM */
  async run<A extends object>(appClass: Type<A>, ...extras: (Plugin | CreateOptions)[]): Promise<MiniApp<A>> {
    const app = await Mini.create(appClass, ...extras)
    const shutdown = async () => {
      await app.stop()
      process.exit(0)
    }
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
    return app
  },
}
