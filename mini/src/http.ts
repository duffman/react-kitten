import type { Server } from 'bun'
import { Injectable, InjectionToken, type Injector } from './di'
import type { MiniApp } from './app'
import type { Plugin } from './plugin'

export type RouteHandler = (request: Request, injector: Injector) => Response | Promise<Response>

/** The current request. Provided to each request's child injector. */
export const REQUEST = new InjectionToken<Request>('REQUEST')

/** Route table filled by services, served by the `http()` plugin */
@Injectable()
export class Router {
  readonly #routes = new Map<string, RouteHandler>()

  add(method: string, path: string, handler: RouteHandler): this {
    this.#routes.set(`${method.toUpperCase()} ${path}`, handler)
    return this
  }

  get(path: string, handler: RouteHandler): this {
    return this.add('GET', path, handler)
  }

  post(path: string, handler: RouteHandler): this {
    return this.add('POST', path, handler)
  }

  match(method: string, path: string): RouteHandler | undefined {
    return this.#routes.get(`${method.toUpperCase()} ${path}`)
  }
}

export interface HttpPlugin extends Plugin {
  /** The port being listened on, once the application has started */
  readonly port: number | undefined
}

/**
 * Serves the `Router` with `Bun.serve`. Every request runs in its own child
 * injector, so `scoped` providers live for exactly one request.
 */
export function http(options: { port?: number, hostname?: string } = {}): HttpPlugin {
  let server: Server<undefined> | null = null

  return {
    name: 'http',
    get port() {
      return server?.port
    },
    onStart(app: MiniApp) {
      const router = app.injector.get(Router)
      server = Bun.serve({
        port: options.port ?? 3000,
        hostname: options.hostname,
        async fetch(request) {
          const handler = router.match(request.method, new URL(request.url).pathname)
          if (!handler) return new Response('Not found', { status: 404 })

          const scope = app.injector.createChild({ provide: REQUEST, useValue: request, scope: 'scoped' })
          try {
            return await handler(request, scope)
          } catch (error) {
            console.error(`[${app.name}]`, error)
            return new Response('Internal server error', { status: 500 })
          } finally {
            await scope.destroy()
          }
        },
      })
    },
    async onStop() {
      await server?.stop(true)
      server = null
    },
  }
}
