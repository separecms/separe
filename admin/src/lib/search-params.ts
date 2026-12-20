// TES-907: the Studio's useSearchParams. React Router's setter hands its updater the parameters of the hook's last
// render, so two writes in one event (Clear all, then the period; a helper that writes twice) each start from the same
// URL and the second undoes the first. This one hands the updater the URL as it is now: the BrowserRouter writes the
// address bar at once (history.pushState / replaceState), so a second write builds on the first, wherever it comes
// from. Same signature as React Router's; the Studio and plugins import it instead (test/studio-url-writes.test.ts).
import { useCallback } from 'react'
import { useSearchParams as useRouterSearchParams, type SetURLSearchParams } from 'react-router'

/** The URL's parameters now, not at the last render. */
export const currentSearchParams = (): URLSearchParams => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search)

/**
 * The page's query parameters and their setter. Pass an updater (`setParams((cur) => …)`) to change some parameters:
 * `cur` is the URL at the moment of the call, so every write of an event counts. A value replaces every parameter.
 */
export function useSearchParams(): [URLSearchParams, SetURLSearchParams] {
  const [params, setRouterParams] = useRouterSearchParams()
  const set = useCallback<SetURLSearchParams>((next, opts) => setRouterParams(typeof next === 'function' ? () => next(currentSearchParams()) : next, opts), [setRouterParams])
  return [params, set]
}
