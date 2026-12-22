import { describe, expect, test } from 'bun:test'
import {
  Application, DependencyError, Injectable, InjectionToken, Injector, Mini, MiniApp, Module, REQUEST, Router,
  definePlugin, http, inject, resolveModules, type AppEvent, type ApplicationHooks, type ModuleImport, type ModuleWithProviders,
} from '../src'

describe('Injector', () => {
  test('root providers are singletons shared with child injectors', () => {
    @Injectable() class Service {}
    const root = new Injector()
    const child = root.createChild()
    expect(root.get(Service)).toBe(child.get(Service))
  })

  test('scoped providers get one instance per child injector', () => {
    @Injectable({ scope: 'scoped' }) class PerScope {}
    const root = new Injector()
    const a = root.createChild()
    const b = root.createChild()
    expect(a.get(PerScope)).toBe(a.get(PerScope))
    expect(a.get(PerScope)).not.toBe(b.get(PerScope))
    expect(() => root.get(PerScope)).toThrow(DependencyError)
  })

  test('transient providers are new on every injection', () => {
    @Injectable({ scope: 'transient' }) class Fresh {}
    const root = new Injector()
    expect(root.get(Fresh)).not.toBe(root.get(Fresh))
  })

  test('inject() works in field initializers', () => {
    const NAME = new InjectionToken<string>('NAME')
    @Injectable() class Greeter { readonly name = inject(NAME) }
    const root = new Injector().provide({ provide: NAME, useValue: 'Delphi' })
    expect(root.get(Greeter).name).toBe('Delphi')
  })

  test('scoped providers can depend on values of their scope', () => {
    const USER = new InjectionToken<string>('USER')
    @Injectable({ scope: 'scoped' }) class Profile { readonly user = inject(USER) }
    const root = new Injector()
    const scope = root.createChild({ provide: USER, useValue: 'ada', scope: 'scoped' })
    expect(scope.get(Profile).user).toBe('ada')
  })

  test('useClass, useFactory, useExisting and multi providers', () => {
    abstract class Store { abstract kind: string }
    class MemoryStore extends Store { kind = 'memory' }
    const ALIAS = new InjectionToken<Store>('ALIAS')
    const HOOKS = new InjectionToken<string[]>('HOOKS')
    const root = new Injector().provide(
      { provide: Store, useClass: MemoryStore },
      { provide: ALIAS, useExisting: Store },
      { provide: HOOKS, useValue: 'a', multi: true },
      { provide: HOOKS, useFactory: () => 'b', multi: true },
    )
    expect(root.get(Store).kind).toBe('memory')
    expect(root.get(ALIAS)).toBe(root.get(Store))
    expect(root.get(HOOKS)).toEqual(['a', 'b'])
  })

  test('tokens with a factory resolve without registration', () => {
    const CLOCK = new InjectionToken('CLOCK', { factory: () => 42 })
    expect(new Injector().get(CLOCK)).toBe(42)
  })

  test('missing and optional providers', () => {
    const MISSING = new InjectionToken<string>('MISSING')
    const root = new Injector()
    expect(() => root.get(MISSING)).toThrow('No provider for InjectionToken(MISSING)')
    expect(root.get(MISSING, { optional: true })).toBeNull()
  })

  test('circular dependencies are reported', () => {
    @Injectable() class A { b = inject(B) }
    @Injectable() class B { a = inject(A) }
    expect(() => new Injector().get(A)).toThrow('Circular dependency')
  })

  test('destroy() calls onDestroy newest first', async () => {
    const calls: string[] = []
    @Injectable() class First { onDestroy() { calls.push('first') } }
    @Injectable() class Second { first = inject(First); onDestroy() { calls.push('second') } }
    const root = new Injector()
    root.get(Second)
    await root.destroy()
    expect(calls).toEqual(['second', 'first'])
    expect(() => root.get(First)).toThrow('destroyed')
  })
})

describe('Modules', () => {
  test('imports are resolved depth first and only once', () => {
    @Module() class Shared {}
    @Module({ imports: [Shared] }) class Users {}
    @Module({ imports: [Shared, Users] }) class Root {}
    expect(resolveModules(Root).map(m => m.type)).toEqual([Shared, Users, Root])
  })

  test('circular imports are reported', () => {
    const imports: ModuleImport[] = []
    @Module({ imports }) class A {}
    @Module({ imports: [A] }) class B {}
    imports.push(B)
    expect(() => resolveModules(A)).toThrow('Circular module import: A -> B -> A')
  })

  test('undecorated imports are reported', () => {
    class Plain {}
    @Module({ imports: [Plain] }) class Root {}
    expect(() => resolveModules(Root)).toThrow('Plain is not decorated')
  })

  test('forRoot() providers are registered', async () => {
    const CONFIG = new InjectionToken<{ url: string }>('CONFIG')
    @Module() class Db {
      static forRoot(url: string): ModuleWithProviders {
        return { module: Db, providers: [{ provide: CONFIG, useValue: { url } }] }
      }
    }
    @Application({ imports: [Db.forRoot('sqlite://test')] }) class App {}
    const app = await Mini.create(App)
    expect(app.injector.get(CONFIG).url).toBe('sqlite://test')
    await app.stop()
  })
})

describe('Application lifecycle', () => {
  test('hooks run in order: module init, plugin setup, onCreate, plugin start ... and back', async () => {
    const calls: string[] = []
    const tracer = definePlugin(() => ({
      name: 'tracer',
      setup: () => { calls.push('plugin.setup') },
      onStart: () => { calls.push('plugin.onStart') },
      onStop: () => { calls.push('plugin.onStop') },
    }))
    @Module() class Feature {
      onModuleInit() { calls.push('module.init') }
      onModuleDestroy() { calls.push('module.destroy') }
    }
    @Application({ imports: [Feature], plugins: [tracer()] })
    class App implements ApplicationHooks {
      onCreate() { calls.push('app.onCreate') }
      onDestroy() { calls.push('app.onDestroy') }
    }

    const app = await Mini.create(App, { args: [] })
    expect(app.state).toBe('running')
    await app.stop()
    expect(app.state).toBe('stopped')
    expect(calls).toEqual([
      'module.init', 'plugin.setup', 'app.onCreate', 'plugin.onStart',
      'plugin.onStop', 'app.onDestroy', 'module.destroy',
    ])
  })

  test('onCreate receives run arguments', async () => {
    let received: string[] = []
    @Application() class App implements ApplicationHooks {
      onCreate(args: { args: string[] }) { received = args.args }
    }
    const app = await Mini.create(App, { args: ['--verbose'] })
    expect(received).toEqual(['--verbose'])
    await app.stop()
  })

  test('the application class can inject services and the app itself', async () => {
    @Injectable() class Counter { value = 0 }
    @Application() class App { counter = inject(Counter); self = inject(MiniApp) }
    const app = await Mini.create(App)
    expect(app.instance.counter).toBe(app.injector.get(Counter))
    expect(app.instance.self).toBe(app)
    await app.stop()
  })

  test('create options providers override module providers', async () => {
    const MODE = new InjectionToken<string>('MODE')
    @Application({ providers: [{ provide: MODE, useValue: 'prod' }] }) class App {}
    const app = await Mini.create(App, { providers: [{ provide: MODE, useValue: 'test' }] })
    expect(app.injector.get(MODE)).toBe('test')
    await app.stop()
  })

  test('undecorated classes are rejected', async () => {
    class Plain {}
    expect(Mini.create(Plain)).rejects.toThrow('not decorated with @Application')
  })
})

describe('Events', () => {
  test('events go through interceptors, onEvent, then listeners', async () => {
    const calls: string[] = []
    const audit = definePlugin(() => ({
      name: 'audit',
      setup(ctx) {
        ctx.intercept(async (event, next) => {
          calls.push(`intercept:${event.name}`)
          await next()
        })
      },
    }))
    @Application({ plugins: [audit()] }) class App implements ApplicationHooks {
      onEvent(event: AppEvent) { calls.push(`onEvent:${event.data}`) }
    }
    const app = await Mini.create(App)
    app.on('ping', () => { calls.push('listener') })
    app.on('*', e => { calls.push(`wildcard:${e.name}`) })
    await app.emit('ping', 1)
    expect(calls).toEqual(['intercept:ping', 'onEvent:1', 'listener', 'wildcard:ping'])
    await app.stop()
  })

  test('an interceptor can swallow events', async () => {
    const seen: string[] = []
    const block = definePlugin(() => ({
      name: 'block',
      setup: ctx => ctx.intercept(async (event, next) => { if (event.name !== 'secret') await next() }),
    }))
    @Application({ plugins: [block()] }) class App {}
    const app = await Mini.create(App)
    app.on('*', e => { seen.push(e.name) })
    await app.emit('secret')
    await app.emit('public')
    expect(seen).toEqual(['public'])
    await app.stop()
  })

  test('unsubscribe stops delivery', async () => {
    @Application() class App {}
    const app = await Mini.create(App)
    let count = 0
    const off = app.on('tick', () => { count++ })
    await app.emit('tick')
    off()
    await app.emit('tick')
    expect(count).toBe(1)
    await app.stop()
  })

  test('errors go to onException, or reject emit() without it', async () => {
    let caught: unknown
    @Application() class Handled implements ApplicationHooks {
      onEvent() { throw new Error('boom') }
      onException(error: unknown) { caught = error }
    }
    const handled = await Mini.create(Handled)
    await handled.emit('x')
    expect((caught as Error).message).toBe('boom')
    await handled.stop()

    @Application() class Unhandled implements ApplicationHooks {
      onEvent() { throw new Error('boom') }
    }
    const unhandled = await Mini.create(Unhandled)
    expect(unhandled.emit('x')).rejects.toThrow('boom')
    await unhandled.stop()
  })

  test('emit() before start or after stop is rejected', async () => {
    @Application() class App {}
    const app = await Mini.create(App)
    await app.stop()
    expect(app.emit('late')).rejects.toThrow('is stopped')
  })
})

describe('http plugin', () => {
  test('serves routes with one child injector per request', async () => {
    const destroyed: string[] = []
    @Injectable({ scope: 'scoped' }) class PerRequest {
      readonly path = new URL(inject(REQUEST).url).pathname
      onDestroy() { destroyed.push(this.path) }
    }
    @Module() class Api {
      router = inject(Router)
      onModuleInit() {
        this.router.get('/hello', (_req, scope) => Response.json({ path: scope.get(PerRequest).path }))
        this.router.post('/fail', () => { throw new Error('nope') })
      }
    }
    @Application({ imports: [Api] }) class App {}

    const server = http({ port: 0 })
    const app = await Mini.create(App, server)
    const base = `http://localhost:${server.port}`

    expect(await (await fetch(`${base}/hello`)).json()).toEqual({ path: '/hello' })
    expect(destroyed).toEqual(['/hello'])
    expect((await fetch(`${base}/missing`)).status).toBe(404)

    const originalError = console.error
    console.error = () => {}
    expect((await fetch(`${base}/fail`, { method: 'POST' })).status).toBe(500)
    console.error = originalError

    await app.stop()
    expect(server.port).toBeUndefined()
  })
})
