import {
  Application, Injectable, InjectionToken, Mini, Module, REQUEST, Router, definePlugin, http, inject,
  type ApplicationHooks, type AppEvent, type ModuleWithProviders, type RunArgs,
} from '../src'

// --- A feature module with forRoot() configuration -------------------------

interface TodoConfig { maxTodos: number }
const TODO_CONFIG = new InjectionToken<TodoConfig>('TODO_CONFIG')

/** Root scoped: one store for the whole application */
@Injectable()
class TodoStore {
  readonly #config = inject(TODO_CONFIG)
  readonly todos: { id: number, title: string }[] = []

  add(title: string) {
    if (this.todos.length >= this.#config.maxTodos) throw new Error('Too many todos')
    const todo = { id: this.todos.length + 1, title }
    this.todos.push(todo)
    return todo
  }
}

/** Scoped: one instance per HTTP request */
@Injectable({ scope: 'scoped' })
class RequestLog {
  readonly #request = inject(REQUEST)
  readonly started = performance.now()

  onDestroy() {
    const url = new URL(this.#request.url)
    console.log(`${this.#request.method} ${url.pathname} ${(performance.now() - this.started).toFixed(1)}ms`)
  }
}

@Module({ providers: [TodoStore] })
class TodoModule {
  static forRoot(config: TodoConfig): ModuleWithProviders {
    return { module: TodoModule, providers: [{ provide: TODO_CONFIG, useValue: config }] }
  }

  readonly #store = inject(TodoStore)
  readonly #router = inject(Router)

  onModuleInit() {
    this.#router
      .get('/todos', (_req, scope) => {
        scope.get(RequestLog)
        return Response.json(this.#store.todos)
      })
      .post('/todos', async (req, scope) => {
        scope.get(RequestLog)
        const { title } = await req.json() as { title: string }
        return Response.json(this.#store.add(title), { status: 201 })
      })
  }
}

// --- A plugin that intercepts every event ----------------------------------

const eventLogger = definePlugin((options: { prefix?: string }) => ({
  name: 'event-logger',
  setup(ctx) {
    ctx.intercept(async (event, next) => {
      console.log(`${options.prefix ?? '[event]'} ${event.name}`, event.data ?? '')
      await next()
    })
  },
}))

// --- The application --------------------------------------------------------

@Application({
  name: 'Todo API',
  imports: [TodoModule.forRoot({ maxTodos: 100 })],
  plugins: [eventLogger({ prefix: '[todo]' })],
})
class TodoApp implements ApplicationHooks {
  readonly #store = inject(TodoStore)

  onCreate(args: RunArgs) {
    console.log(`Todo API starting with args: ${JSON.stringify(args.args)}`)
    this.#store.add('Try Mini')
  }

  onEvent(event: AppEvent) {
    if (event.name === 'todo:add') this.#store.add(String(event.data))
  }

  onException(error: unknown, event: AppEvent) {
    console.error(`Event ${event.name} failed:`, error instanceof Error ? error.message : error)
  }

  onDestroy() {
    console.log(`Todo API stopped with ${this.#store.todos.length} todos`)
  }
}

const port = Number(process.env.PORT ?? 3000)
const app = await Mini.run(TodoApp, http({ port }))
await app.emit('todo:add', 'Added through the event bus')
console.log(`Listening on http://localhost:${port}/todos (Ctrl+C to stop)`)
