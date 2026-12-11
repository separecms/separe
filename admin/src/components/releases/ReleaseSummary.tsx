// TES-770: a release's summary on its page. "Draft with AI" drafts it with the project's AI model from the release's
// versions read with your access (what it adds, changes and removes, with the notable field changes); you edit the
// text and save it on the release (sanity.action.release.edit metadata.summary). Versions you cannot read are counted
// and the draft says so plainly. Without AI (the module off, no model, no AI use for your role, the actions agent
// off) you can still write the summary by hand ("Write summary"). Published and archived releases show it read-only.
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Loader2, Pencil, ScrollText, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useAgentStatus } from '@/lib/agent'
import { ago } from '@/lib/time'
import { releasesApi, type Release, type SummaryDraft } from '@/lib/releases'
import { describeError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'

const MAX = 8000

export function ReleaseSummarySection({ release, editable, onSaved }: { release: Release & { documents: unknown[] }; editable: boolean; onSaved: () => void }) {
  const p = useProject()
  const stored = release.summary ?? null
  const [text, setText] = useState<string | null>(null) // null: not editing
  const [facts, setFacts] = useState<Omit<SummaryDraft, 'text' | 'releaseId' | 'documents' | 'moreDocuments'> | null>(null)
  const [saving, setSaving] = useState(false)
  const rapi = releasesApi(p.pid, p.ds)
  const draft = useMutation({
    mutationFn: () => rapi.draftSummary(release.id),
    onSuccess: (d) => { setText(d.text); setFacts({ unreadable: d.unreadable, model: d.model, draftedAt: d.draftedAt }) },
  })
  const edit = () => { setText(stored?.text ?? ''); setFacts(null); draft.reset() }
  const cancel = () => { setText(null); setFacts(null); draft.reset() }
  const save = async (value: string | null) => {
    setSaving(true)
    try {
      const v = value?.trim() ? value.trim() : null
      await rapi.update(release.id, { summary: v && facts ? { text: v, draftedAt: facts.draftedAt, model: facts.model, unreadable: facts.unreadable } : v })
      toast.success(v ? 'Summary saved' : 'Summary removed')
      setText(null); setFacts(null)
      onSaved()
    } catch (e) { toastError(e) } finally { setSaving(false) }
  }
  const canDraft = editable && release.documents.length > 0
  return (
    <section aria-labelledby="rel-summary" className="space-y-2" data-testid="release-summary">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="rel-summary" className="text-sm font-medium">Summary</h2>
        {text === null && editable && (
          <div className="flex flex-wrap gap-2">
            {canDraft && p.moduleOn('ai') && <DraftButton busy={draft.isPending} redraft={!!stored} onClick={() => draft.mutate()} />}
            {stored && <Button size="sm" variant="outline" onClick={edit} data-testid="release-summary-edit"><Pencil />Edit</Button>}
          </div>
        )}
      </div>
      {draft.isPending && text === null ? (
        <div className="space-y-2 rounded-xl border p-3" aria-busy="true" aria-label="Writing the summary"><Skeleton className="h-4 w-11/12" /><Skeleton className="h-4 w-4/5" /><Skeleton className="h-4 w-2/3" /></div>
      ) : text !== null ? (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void save(text) }}>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} maxLength={MAX} aria-label="Release summary" autoFocus className="text-sm" data-testid="release-summary-text"
            placeholder="What this release adds, changes and removes" />
          <p className="text-xs text-muted-foreground">
            {facts ? `Drafted with ${facts.model ?? 'the project’s model'} from the versions you can read. Check it before you save.` : 'Shown on this page and to agents (get_release).'}
            {facts && facts.unreadable > 0 && ` ${facts.unreadable} version${facts.unreadable === 1 ? '' : 's'} could not be read with your access; the text says so.`}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={cancel} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={saving || (!text.trim() && !stored)} data-testid="release-summary-save">{saving ? <Loader2 className="animate-spin" /> : null}Save summary</Button>
          </div>
        </form>
      ) : stored ? (
        <div className="space-y-2 rounded-xl border p-3">
          <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="release-summary-stored">{stored.text}</p>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{stored.model ? `Drafted with ${stored.model}` : 'Written by hand'} · updated {ago(stored.updatedAt)}</span>
            {editable && <Button size="sm" variant="ghost" className="h-7 text-muted-foreground" onClick={() => save(null)} disabled={saving} aria-label="Remove the summary"><Trash2 />Remove</Button>}
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-2 rounded-xl border border-dashed p-3 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between" data-testid="release-summary-empty">
          <span className="flex items-center gap-2"><ScrollText className="size-4 shrink-0" aria-hidden />{editable ? 'No summary yet. Write what this release adds, changes and removes, for reviewers and agents.' : 'No summary.'}</span>
          {editable && <Button size="sm" variant="ghost" onClick={edit} data-testid="release-summary-write"><Pencil />Write summary</Button>}
        </div>
      )}
      {draft.error != null && text === null && (
        <Alert variant="destructive" data-testid="release-summary-error"><AlertTitle>{describeError(draft.error).title}</AlertTitle>{describeError(draft.error).description && <AlertDescription>{describeError(draft.error).description}</AlertDescription>}</Alert>
      )}
    </section>
  )
}

/** "Draft with AI": only when the project's AI can run actions for you (the ✨ menu's rule). */
function DraftButton({ busy, redraft, onClick }: { busy: boolean; redraft: boolean; onClick: () => void }) {
  const p = useProject()
  const status = useAgentStatus(p.papi, p.pid)
  const on = !!status.data?.enabled && status.data.actionsAgent?.enabled !== false
  if (!on) return null
  return <Button size="sm" variant="outline" onClick={onClick} disabled={busy} data-testid="release-summary-draft">{busy ? <Loader2 className="animate-spin" /> : <Sparkles />}{redraft ? 'Draft again with AI' : 'Draft with AI'}</Button>
}
