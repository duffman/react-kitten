import './polyfill'

export type Type<T = unknown> = new (...args: any[]) => T
export type AbstractType<T = unknown> = abstract new (...args: never[]) => T

type Metadata = Record<PropertyKey, unknown>

export function readMetadata<T>(target: object, key: PropertyKey): T | undefined {
  const metadata = (target as { [Symbol.metadata]?: Metadata })[Symbol.metadata]
  return metadata?.[key] as T | undefined
}

export const META = {
  injectable: Symbol('mini:injectable'),
  module: Symbol('mini:module'),
  application: Symbol('mini:application'),
} as const
