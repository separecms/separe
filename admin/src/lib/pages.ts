// TES-891: a personal note, a shared note and a page of a knowledge base side by side (docs/guides/workspace.md): what
// counts as a page, and who reads each of the three, in words. "New page" (components/templates), the command palette, the
// Notes screen and the copy of a note into a page read them here.
import { BookText, Globe, Lock, Users, UsersRound, type LucideIcon } from 'lucide-react'
import { isDocumentMode } from '@/fields/properties/model'
import { hasDocumentVisibility, isFormType, isPrivateType } from './forms'
import type { WorkedOnPage } from './notes'
import type { TypeDef } from './types'

/** A document type whose documents are pages: a page tree or the Notion-style editor (the server's isPageType). */
export const isPageType = (t: TypeDef): boolean => t.type === 'document' && !t.singleton && !t.taxonomy && !isFormType(t) && !t.name.startsWith('separe.') && (!!t.tree || isDocumentMode(t))

export type NoteVisibility = 'personal' | 'shared'
export const NOTE_KINDS: { visibility: NoteVisibility; label: string; readers: string; icon: LucideIcon }[] = [
  { visibility: 'personal', label: 'Personal note', readers: 'Only you can read it', icon: Lock },
  { visibility: 'shared', label: 'Shared note', readers: 'Everyone in the project', icon: Users },
]

/** Who will read a new page of a type. */
export const newPageReaders = (t: TypeDef): string => (isPrivateType(t) || (hasDocumentVisibility(t) && t.visibility === 'private') ? 'Everyone in the project whose role reads it' : 'The project, and the website once published')

/** Who reads an existing page (the server's `readers`). */
export const PAGE_READERS: Record<WorkedOnPage['readers'], { text: string; icon: LucideIcon }> = {
  people: { text: 'Only the people it is shared with', icon: UsersRound },
  project: { text: 'Everyone in the project whose role reads it', icon: BookText },
  website: { text: 'The project and the website', icon: Globe },
}
