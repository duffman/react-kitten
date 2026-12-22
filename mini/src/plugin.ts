import type { Injector, Provider } from './di'
import type { AppEvent, MiniApp } from './app'

/**
 * Wraps every event emitted through the application. Call `next()` to pass
 * it on; skip it to swallow the event.
 */
export type EventInterceptor = (event: AppEvent, next: () => Promise<void>) => Promise<void>

export interface PluginContext {
  readonly app: MiniApp
  readonly injector: Injector
  /** Registers providers on the root injector */
  provide(...providers: Provider[]): void
  /** Adds an event interceptor; interceptors run in installation order */
  intercept(interceptor: EventInterceptor): void
}

export interface Plugin {
  readonly name: string
  /** Runs before the application instance is created */
  setup?(context: PluginContext): void | Promise<void>
  /** Runs after the application's `onCreate` */
  onStart?(app: MiniApp): void | Promise<void>
  /** Runs when the application stops, in reverse installation order */
  onStop?(app: MiniApp): void | Promise<void>
}

/**
 * Declares a configurable plugin:
 *
 * ```ts
 * export const banner = definePlugin((options: { text?: string }) => ({
 *   name: 'banner',
 *   onStart: () => console.log(options.text ?? 'started'),
 * }))
 *
 * @Application({ plugins: [banner({ text: 'hi' })] })
 * ```
 */
export function definePlugin<O extends object = Record<string, never>>(factory: (options: O) => Plugin) {
  return (options: O = {} as O): Plugin => factory(options)
}
