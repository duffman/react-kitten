/**
 * Mini: a small decorator-based application framework for Bun.
 *
 * `@Application` + `@Module` + `@Injectable` with `inject()`, plugins with
 * lifecycle hooks and event interceptors, and an event bus.
 */
import './polyfill'

export {
  Injector, InjectionToken, Injectable, inject, runInInjectionContext, DependencyError,
} from './di'
export type {
  Scope, Provider, ProviderToken, ClassProvider, ValueProvider, FactoryProvider, ExistingProvider,
  InjectableOptions, OnDestroy,
} from './di'

export { Module, resolveModules } from './module'
export type { ModuleOptions, ModuleWithProviders, ModuleImport, OnModuleInit, OnModuleDestroy } from './module'

export { definePlugin } from './plugin'
export type { Plugin, PluginContext, EventInterceptor } from './plugin'

export { Application, Mini, MiniApp } from './app'
export type {
  ApplicationOptions, ApplicationHooks, AppEvent, AppState, CreateOptions, EventListener, RunArgs,
} from './app'

export { http, Router, REQUEST } from './http'
export type { HttpPlugin, RouteHandler } from './http'

export type { Type, AbstractType } from './metadata'
