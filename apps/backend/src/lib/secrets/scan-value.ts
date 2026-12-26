import { redactTokenShapesSync } from './scan'

function mapStrings(value: unknown): unknown {
  if (typeof value === 'string') return redactTokenShapesSync(value)
  if (Array.isArray(value)) return value.map(mapStrings)
  if (!value || typeof value !== 'object') return value

  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, mapStrings(inner)]))
}

/**
 * `redactTokenShapesSync` for every string in a JSON value, such as a tool call or a runtime
 * snapshot: an agent may print a key by mistake on a command line or in terminal output.
 * Returns the same object when there is none.
 */
export function redactTokenShapesIn<T extends object>(value: T): T {
  const json = JSON.stringify(value)

  return redactTokenShapesSync(json) === json ? value : (mapStrings(value) as T)
}
