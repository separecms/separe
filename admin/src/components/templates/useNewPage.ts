// TES-891: "New page": a personal note, a shared note or a page of one of the project's page types, as one choice. The
// Notes screen, the root of Content and the command palette offer what this hook returns.
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { createDocument, newDocumentPlace } from '@/screens/desk/actions'
import { invalidateNotes, notesApi } from '@/lib/notes'
import { NOTE_KINDS, isPageType, type NoteVisibility } from '@/lib/pages'
import { useProject } from '@/lib/project'
import { toastError } from '@/lib/toast'
import type { TypeDef } from '@/lib/types'
import { useCreatableTypes } from './NewDocument'

/** What "New page" offers this person: notes while they are on, and the page types they may write. `count` 1: no choice to make. */
export function useNewPage(o: { notebook?: string } = {}) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const notes = p.moduleOn('workspace.notes') && p.can('content:write')
  const types = useCreatableTypes(p.schema.types.filter((t) => isPageType(t) && p.canReadType(t.name)))
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn() } catch (e) { toastError(e) } finally { setBusy(false) } }
  const openPage = async (id: string, t: TypeDef) => {
    void qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds] })
    void invalidateNotes(qc, p.pid, p.ds)
    navigate(p.to('content', t.name, id))
  }
  return {
    notes, types, busy, openPage, count: (notes ? NOTE_KINDS.length : 0) + types.length,
    createNote: (visibility: NoteVisibility) => run(async () => {
      const n = await notesApi(p.pid, p.ds).create({ title: '', visibility, ...(o.notebook ? { notebook: o.notebook } : {}) })
      void invalidateNotes(qc, p.pid, p.ds)
      navigate(p.to('notes', n.id), { state: { fresh: true } })
    }),
    createPage: (t: TypeDef) => run(async () => openPage(await createDocument(p, t.name, await newDocumentPlace(p, t)), t)),
  }
}
