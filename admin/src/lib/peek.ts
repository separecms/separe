// TES-788: Peek. A read-only card of a document, opened with Space (or a row's hover button) in document lists, Tasks,
// a release and the calendar, without leaving the list. A row is peekable when it carries `peekAttrs` (instant-core.ts);
// the host (components/app/PeekHost.tsx) finds the focused row by them, so a list needs no code of its own. The card
// reads the document through the editor's request (the same access checks: a document the person may not read is not
// found), and rows of types the person may not read get no peek at all.
import { create } from '@/components/app/store'
import type { PeekTarget } from './instant-core'

export type { PeekTarget } from './instant-core'
export { peekAttrs, peekTargetOf } from './instant-core'

export const peekStore = create<PeekTarget | null>(null)
export const openPeek = (t: PeekTarget) => peekStore.set(t)
export const closePeek = () => peekStore.set(null)
export const togglePeek = (t: PeekTarget) => peekStore.set((cur) => (cur?.id === t.id ? null : t))
/** A card is open: J and K move it along the list instead of opening documents. */
export const peekOpen = () => peekStore.get() !== null
