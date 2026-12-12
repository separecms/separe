// TES-809: the Studio's connection state, for the offline bar (ConnectionBar in components/app/StateScreen.tsx) and the placeholders
// that wait for it. Two signals: the browser's own (navigator.onLine with the online and offline events), and the
// requests of lib/api.ts, which report a fetch that got no answer at all (the network or the server is away while the
// browser still says it is online) and every answer that came back. Pure and DOM-optional: test/state-screens.test.ts
// runs it in Node.

/** online: all is well; offline: the browser has no network; unreachable: online, but the last request got no answer. */
export type Connection = 'online' | 'offline' | 'unreachable'

/** The state from the two signals. The browser saying offline wins: it is the more precise of the two. */
export const connectionState = (browserOnline: boolean, answering: boolean): Connection => (!browserOnline ? 'offline' : answering ? 'online' : 'unreachable')

const browserOnline = () => (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : true)

let answering = true
let current: Connection = connectionState(browserOnline(), answering)
const listeners = new Set<() => void>()
const update = () => {
  const next = connectionState(browserOnline(), answering)
  if (next === current) return
  current = next
  listeners.forEach((fn) => fn())
}

/** lib/api.ts: a request got an answer (`true`, any status) or none at all (`false`, a failed fetch). */
export function reportAnswer(ok: boolean) {
  if (answering === ok) return
  answering = ok
  update()
}

if (typeof addEventListener === 'function') {
  // Back online: assume the server answers again (the refetches that follow say otherwise if it does not).
  addEventListener('online', () => { answering = true; update() })
  addEventListener('offline', update)
}

/** For useSyncExternalStore. */
export const connectionStore = {
  subscribe: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } },
  get: (): Connection => current,
  server: (): Connection => 'online',
}

/** The words of the bar: one sentence, the second half says what happens to work in progress. */
export function connectionCopy(c: Exclude<Connection, 'online'>): { title: string; description: string } {
  return c === 'offline'
    ? { title: 'You are offline.', description: 'Changes wait until the connection is back.' }
    : { title: 'Cannot reach the server.', description: 'The Studio keeps trying and refreshes when it answers.' }
}
