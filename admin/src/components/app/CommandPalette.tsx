// ⌘K palette shell (TES-015; TES-517 B17: the one palette of the Studio, mounted by the project layout and the instance
// shell): the hotkey and the open state live in the main chunk; the dialog (cmdk, document
// search, create actions) is a lazy chunk loaded on first open. TES-491: the palette also starts manual automations;
// their run dialog (with the trigger's inputs) is mounted here, so it stays open after the palette closes.
// TES-786: the `?` sheet of keyboard shortcuts is mounted here too (a lazy chunk of its own).
import { lazy, Suspense, useState } from 'react'
import { useShortcut } from '@/lib/hooks'
import type { Automation } from '@/lib/automations'
import { create } from './store'

export const paletteStore = create(false)
/** What the palette opens with (empty again when it closes). */
export const paletteQuery = create('')
/** Open ⌘K with words typed elsewhere (the searches of Settings and Server admin). */
export function openPalette(query: string) { paletteQuery.set(query); paletteStore.set(true) }
/** TES-786: the keyboard shortcuts sheet (`?`). */
export const shortcutsSheetStore = create(false)
/** TES-491: the manual automation the palette is running (its run dialog is open). */
export const runAutomationStore = create<Automation | null>(null)
const CommandPaletteDialog = lazy(() => import('./CommandPaletteDialog'))
const ShortcutsSheet = lazy(() => import('./ShortcutsSheet'))
const RunAutomationDialog = lazy(() => import('@/components/automations/RunAutomationDialog'))

export function CommandPalette() {
  const open = paletteStore.use()
  const sheet = shortcutsSheetStore.use()
  const running = runAutomationStore.use()
  const [used, setUsed] = useState(false)
  const [sheetUsed, setSheetUsed] = useState(false)
  useShortcut('palette', (e) => { e.preventDefault(); shortcutsSheetStore.set(false); paletteStore.set(!paletteStore.get()) })
  useShortcut('shortcuts', (e) => { e.preventDefault(); shortcutsSheetStore.set(true) })
  if (open && !used) setUsed(true)
  if (sheet && !sheetUsed) setSheetUsed(true)
  // Mounted once opened, so closing animates and reopening is instant.
  return (
    <>
      {used ? <Suspense fallback={null}><CommandPaletteDialog /></Suspense> : null}
      {sheetUsed ? <Suspense fallback={null}><ShortcutsSheet /></Suspense> : null}
      {running ? <Suspense fallback={null}><RunAutomationDialog key={running.id} automation={running} open onOpenChange={(o) => { if (!o) runAutomationStore.set(null) }} /></Suspense> : null}
    </>
  )
}
