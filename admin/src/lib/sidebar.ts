// The project sidebar's collapsed state (icons only), remembered in this browser. A store, so the sidebar's own button,
// its edge handle (the calm look, TES-779) and the ⌘K command "Collapse the sidebar" share it.
import { create } from '@/components/app/store'
import { storage } from './hooks'

const KEY = 'nav.collapsed'
export const sidebarCollapsedStore = create<boolean>(storage.get<boolean>(KEY, false))
export function toggleSidebar() {
  sidebarCollapsedStore.set((c) => { storage.set(KEY, !c); return !c })
}
