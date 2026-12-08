// Code splitting (TES-015): a lazy component from a named export, so a screen's module is its own chunk and loads when
// the screen is first shown. Render it inside a <Suspense> with a skeleton as the fallback.
import { lazy, type ComponentType } from 'react'

/** `const MyPage = named(() => import('@/screens/area/MyPage'), 'MyPage')` */
export const named = <K extends string>(load: () => Promise<Record<K, ComponentType<any>>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })))
