// Minimal external store for app-wide UI state (command palette, dialogs).
import { useSyncExternalStore } from 'react'
export function create<T>(initial: T) {
  let value = initial
  const subs = new Set<() => void>()
  return {
    get: () => value,
    set: (v: T | ((p: T) => T)) => { value = typeof v === 'function' ? (v as (p: T) => T)(value) : v; subs.forEach((f) => f()) },
    use: () => useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb) } }, () => value),
  }
}
