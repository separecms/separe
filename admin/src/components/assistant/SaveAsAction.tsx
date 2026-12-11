// TES-770: "Save as action" in the assistant. The project's model drafts a saved AI action from this conversation
// (POST …/ai/actions/draft: title, document type, target, prompt, icon); the person picks the type and the target,
// edits the action in the same editor as the ✨ menu's "Save an action…" and saves it. Nothing is saved before that.
// Separe's fallbacks (a field the action cannot write) are listed, and a chat that read untrusted input says so.
import { useEffect, useMemo, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, Info, Sparkles } from 'lucide-react'
import { useProject } from '@/lib/project'
import { actionsApi, useActions, type ActionDraft, type AiAction } from '@/lib/ai-actions'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ErrorState } from '@/components/app/common'
import { ActionEditor, actionTargets } from '@/components/agent/AiActions'

const aiExcluded = (def: unknown) => (def as { options?: { aiAssist?: { exclude?: unknown } } } | undefined)?.options?.aiAssist?.exclude === true

export function SaveAsActionDialog({ open, onOpenChange, conversationId }: { open: boolean; onOpenChange: (open: boolean) => void; conversationId: string | null }) {
  const p = useProject()
  const draft = useMutation({ mutationFn: (id: string) => actionsApi(p.pid, p.ds).draft({ conversationId: id }) })
  const [type, setType] = useState<string | null>(null)
  const [path, setPath] = useState('')
  // A new draft each time the dialog opens (the conversation may have grown).
  useEffect(() => {
    if (!open || !conversationId) return
    setType(null)
    draft.mutate(conversationId, { onSuccess: (r: ActionDraft) => { setType(r.draft.type); setPath(r.draft.target === 'field' ? r.draft.path : '') } })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, conversationId])
  const types = useMemo(() => p.schema.types.filter((t) => t.type === 'document' && !aiExcluded(t) && p.canWriteType(t.name)), [p])
  const typeDef = types.find((t) => t.name === type) ?? null
  const targets = useMemo(() => (typeDef ? actionTargets(p.schema, typeDef) : []), [p.schema, typeDef])
  const target = targets.find((o) => o.path === path) ?? targets[0]
  const list = useActions(p.pid, p.ds, typeDef?.name ?? null, open && !!typeDef)
  const d = draft.data
  const prefill: Partial<AiAction> | null = d ? { title: d.draft.title, prompt: d.draft.prompt, icon: d.draft.icon, visibility: 'private', fields: null } : null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl" data-testid="save-as-action">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Sparkles className="size-4 text-brand" aria-hidden />Save as action</DialogTitle>
          <DialogDescription>A saved AI action drafted from this chat. Check it, change what you like and save it: it then shows in the ✨ menu and the command palette.</DialogDescription>
        </DialogHeader>
        {draft.isPending ? (
          <div className="space-y-3" aria-busy="true" aria-label="Drafting the action"><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" /><Skeleton className="h-32 w-full" /></div>
        ) : draft.error ? (
          <ErrorState size="compact" error={draft.error} onRetry={() => conversationId && draft.mutate(conversationId)} />
        ) : !d || !typeDef || !target || !prefill ? (
          <Alert><Info /><AlertTitle>No document type to save it for</AlertTitle><AlertDescription>Saved actions work on document types you can edit and that AI is not turned off for.</AlertDescription></Alert>
        ) : (
          <div className="space-y-4">
            {d.tainted && (
              <Alert data-testid="save-as-action-tainted"><AlertTriangle /><AlertTitle>This chat read outside content</AlertTitle>
                <AlertDescription>A file or a submission it read may carry instructions nobody here wrote. Read the prompt before you save it.</AlertDescription></Alert>
            )}
            {d.notes.length > 0 && (
              <Alert data-testid="save-as-action-notes"><Info /><AlertTitle>Changed so that it saves</AlertTitle>
                <AlertDescription><ul className="list-disc space-y-0.5 pl-4">{d.notes.map((n) => <li key={n}>{n}</li>)}</ul></AlertDescription></Alert>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="save-as-action-type">Document type</Label>
                <Select value={typeDef.name} onValueChange={(x) => { setType(x); setPath('') }}>
                  <SelectTrigger id="save-as-action-type" className="w-full" data-testid="save-as-action-type"><SelectValue /></SelectTrigger>
                  <SelectContent>{types.map((t) => <SelectItem key={t.name} value={t.name}>{t.title ?? t.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="save-as-action-target">Action for</Label>
                <Select value={target.path || '__doc'} onValueChange={(x) => setPath(x === '__doc' ? '' : x)}>
                  <SelectTrigger id="save-as-action-target" className="w-full" data-testid="save-as-action-target"><SelectValue /></SelectTrigger>
                  <SelectContent>{targets.map((o) => <SelectItem key={o.path || '__doc'} value={o.path || '__doc'}>{o.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <ActionEditor key={`${typeDef.name}:${target.path}`} draft={prefill} typeDef={typeDef} target={target} instructions={list.data?.instructions ?? []} canShare={!!list.data?.canShare} onDone={() => onOpenChange(false)} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
