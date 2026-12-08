// TES-722: the slash menu's actions, as in Notion: "Page" creates a child page of the open page (types with a page tree)
// and puts a mention of it in the text; "Link to page" opens the "[[" page picker. Each is offered only where it works:
// a mention member that takes documents, and for "Page" a page tree on the open document's type.
import { useRef } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { useEditor } from '@portabletext/editor'
import { useProject } from '@/lib/project'
import { docPath } from '@/lib/links'
import { toastError } from '@/lib/toast'
import { createDocument } from '@/screens/desk/actions'
import { invalidateDesk } from '@/components/structure/api'
import { invalidatePageTree, newPageAttributes } from '@/components/tree/api'
import { useTreeTrail } from '@/components/tree/EditorTree'
import type { TypeDef } from '@/lib/types'
import { useForm } from '../context'
import type { PTLinkConfig } from './links'

export type SlashAction = 'page' | 'link'

/** Which actions the text offers: "Link to page" with a mention member for documents, "Page" also on a page tree. */
export function slashActionsFor(typeDef: TypeDef | undefined, docId: string | undefined, links: PTLinkConfig): SlashAction[] {
  if (!links.mention) return []
  const takes = (t: string) => links.mention!.to.length === 0 || links.mention!.to.includes(t)
  return [...(typeDef?.tree && docId && takes(typeDef.name) ? ['page' as const] : []), 'link']
}

/** Runs a slash action (inside the editor). */
export function useSlashActions(enabled: boolean): (action: SlashAction) => void {
  const editor = useEditor()
  const f = useForm()
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const typeDef: TypeDef | undefined = f?.typeDef
  const id = typeof f?.doc?._id === 'string' ? f.doc._id.replace(/^drafts\./, '') : ''
  const lang = typeof f?.doc?._lang === 'string' ? f.doc._lang : undefined
  // The open page's children, for the new page's place among them (the child-pages list reads the same, cached).
  const trail = useTreeTrail(typeDef ?? ({ name: '' } as TypeDef), id, enabled && typeDef?.tree ? lang : null)
  const busy = useRef(false)
  return (action) => {
    if (action === 'link') {
      // The "[[" picker opens on the second "[" (MentionMenu's guard).
      editor.send({ type: 'insert.text', text: '[' })
      editor.send({ type: 'insert.text', text: '[' })
      editor.send({ type: 'focus' })
      return
    }
    if (!typeDef?.tree || !id || busy.current) return
    busy.current = true
    const t = typeDef
    createDocument(p, t.name, newPageAttributes(t, trail.children, id, '', p.defaultLocale, lang, p.site))
      .then(async (childId) => {
        editor.send({ type: 'insert.inline object', inlineObject: { name: 'mention', value: { _ref: childId, _weak: true } } } as never)
        editor.send({ type: 'insert.span', text: ' ' } as never)
        editor.send({ type: 'focus' })
        await invalidatePageTree(qc, p.pid, p.ds, t.name)
        invalidateDesk(qc, p.pid, p.ds)
        toast.success(`${t.title ?? t.name} created under this one`, { action: { label: 'Open', onClick: () => navigate(docPath(p.to, t.name, childId)) } })
      })
      .catch(toastError)
      .finally(() => { busy.current = false })
  }
}
