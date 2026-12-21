// TES-920: only a tab in front holds Server-Sent Events streams. A browser opens at most six connections to a server
// over HTTP/1.1, shared by all its tabs, and a stream holds one for as long as it is open: with a stream in every tab,
// a few Studio tabs leave no connection for requests, and every screen waits. A hidden tab closes its streams and, when
// it comes back, opens them again and catches up (lib/live.ts, lib/live-stream.ts).

/** Is this browser tab in front? */
export const tabVisible = (): boolean => document.visibilityState !== 'hidden'

/** Called when the tab comes to the front (`true`) or goes behind (`false`); returns the unsubscribe. */
export function onTabVisible(fn: (visible: boolean) => void): () => void {
  const on = () => fn(tabVisible())
  document.addEventListener('visibilitychange', on)
  return () => document.removeEventListener('visibilitychange', on)
}
