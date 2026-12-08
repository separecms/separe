// ⌘K palette shell (TES-015; TES-517 B17: the one palette of the Studio, mounted by the project layout and the instance
// shell): the hotkey and the open state live in the main chunk; the dialog (cmdk, document
// search, create actions) is a lazy chunk loaded on first open. TES-491: the palette also starts manual automations;
// their run dialog (with the trigger's inputs) is mounted here, so it stays open after the palette closes.
import { lazy, Suspense, useState } from 'react'
import { useHotkey } from '@/lib/hooks'
import type { Automation } from '@/lib/automations'
import { create } from './store'

export const paletteStore = create(false)
/** TES-491: the manual automation the palette is running (its run dialog is open). */
export const runAutomationStore = create<Automation | null>(null)
const CommandPaletteDialog = lazy(() => import('./CommandPaletteDialog'))
const RunAutomationDialog = lazy(() => import('@/components/automations/RunAutomationDialog'))

export function CommandPalette() {
  const open = paletteStore.use()
  const running = runAutomationStore.use()
  const [used, setUsed] = useState(false)
  useHotkey('mod+k', (e) => { e.preventDefault(); paletteStore.set(!paletteStore.get()) })
  if (open && !used) setUsed(true)
  // Mounted once opened, so closing animates and reopening is instant.
  return (
    <>
      {used ? <Suspense fallback={null}><CommandPaletteDialog /></Suspense> : null}
      {running ? <Suspense fallback={null}><RunAutomationDialog key={running.id} automation={running} open onOpenChange={(o) => { if (!o) runAutomationStore.set(null) }} /></Suspense> : null}
    </>
  )
}
