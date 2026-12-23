// TES-993: this browser's address is not one of the server's allowed addresses (403 address_not_allowed). The Studio
// stops where it is: components/app/AddressRefused.tsx covers it, and every request waits here instead of failing, so
// no screen turns into an error and nothing typed is lost. The server refused them before doing anything, so sending
// them again is safe: when an address is accepted again, the waiting requests go on (a save, a list, a sign-in).
// No imports from the rest of the Studio: lib/api.ts uses it for every request.

let refused: string | null = null
/** Counts the times the Studio was let in again: live streams start over. */
let returns = 0
let waiting: (() => void)[] = []
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((fn) => fn())

/** A request was refused from `address` (as the server sees it). */
export function refuseAddress(address: string) {
  if (refused === address) return
  refused = address
  tell()
}

/** The server answers this browser again: let the waiting requests go. */
export function allowAddress() {
  if (refused === null) return
  refused = null
  returns++
  const go = waiting
  waiting = []
  tell()
  go.forEach((fn) => fn())
}

/** Resolves once this address is not refused (any more); undefined when there is nothing to wait for. */
export const addressAllowed = (): Promise<void> | undefined => (refused === null ? undefined : new Promise((ok) => { waiting.push(ok) }))

/** For useSyncExternalStore. */
export const addressStore = {
  subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
  refused: () => refused,
  returns: () => returns,
}
