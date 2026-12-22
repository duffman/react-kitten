# Mini

A small decorator-based application framework for Bun, extracted from SubZero. It keeps the application core and drops the VCL, React client and WebSocket transport.

- `@Application`, `@Module` with `imports` and `static forRoot()`
- `@Injectable` with `root`, `scoped` and `transient` lifetimes, `inject()` in field initializers
- Plugins with `setup` / `onStart` / `onStop` and event interceptors
- An event bus: `app.emit()`, `app.on()`, the app's `onEvent` / `onException`
- An optional `http()` plugin with a `Router` and one child injector per request

```ts
import { Application, Injectable, Mini, inject, http, type RunArgs } from '@react-kitten/mini'

@Injectable()
class Greeter {
  greet(name: string) { return `Hello, ${name}!` }
}

@Application({ name: 'Hello' })
class MyApp {
  #greeter = inject(Greeter)

  onCreate(args: RunArgs) { console.log(this.#greeter.greet(args.args[0] ?? 'world')) }
  onDestroy() { console.log('bye') }
}

await Mini.run(MyApp, http({ port: 3000 }))
```

## Lifecycle

`Mini.create()` / `Mini.run()` start the app in this order, and `app.stop()` unwinds it:

1. Resolve the module graph and register every provider on the root injector
2. Construct module classes, call `onModuleInit()`
3. Plugin `setup()`
4. Construct the `@Application` class, call `onCreate(args)`
5. Plugin `onStart()`

Stop: plugin `onStop()` (reverse order), `onDestroy()`, `onModuleDestroy()` (reverse order), then `onDestroy()` on every injected service.

`Mini.run()` also stops the app on SIGINT / SIGTERM.

## Commands

```sh
bun install
bun test           # 25 tests
bun run example    # Todo API on http://localhost:3000/todos
bun run typecheck
```
