// 0.54 (TES-447): the open pages home (screens/pages/PagesHome.tsx) registers its sidebar toggle here, so the command
// palette can offer "Hide / Show the page sidebar" (⌘\) while a Notion-style type is open. A tiny module: the palette
// stays out of the pages chunk.
import { create } from '@/components/app/store'

export interface PagesSidebarControl { hidden: boolean; toggle: () => void }
export const pagesSidebarStore = create<PagesSidebarControl | null>(null)
