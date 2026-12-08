// TES-311: start loading a project screen's code while the project and its schema are still being fetched, instead of
// after (the lazy route renders only once ProjectLayout has its data). The imports are the same ones App.tsx makes
// lazy, so the chunks are shared and loaded once.
const SCREENS: Record<string, () => Promise<unknown>> = {
  content: () => import('@/screens/desk/Desk'),
  media: () => import('@/screens/media/MediaPage'),
  dashboard: () => import('@/screens/Dashboard'),
}

/** Preload the screen for the section in this /admin/p/:pid/:ds/<section> path (Content for the project root). */
export function preloadProjectScreen(pathname: string) {
  const m = /^(?:\/admin)?\/p\/[^/]+(?:\/[^/]+)?(?:\/([^/]+))?/.exec(pathname)
  if (!m) return
  SCREENS[m[1] ?? 'content']?.().catch(() => { /* the route loads it again and shows the error */ })
}
