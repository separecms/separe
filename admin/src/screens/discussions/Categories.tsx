// TES-585: the categories of a project's discussions (project admins): create, rename, describe, colour and delete.
// Deleting a category keeps its discussions, without a category.
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2, Pencil, Plus, Tags, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { CATEGORY_COLORS, CATEGORY_SWATCH, discussionsApi, invalidateDiscussions, useDiscussionCategories, type Category, type CategoryColor } from '@/lib/discussions'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { EmptyState } from '@/components/app/layout'
import { confirmDialog } from '@/components/app/confirm'
import { cn } from '@/lib/utils'
import { CategoryBadge } from './parts'

export function CategoriesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const q = useDiscussionCategories()
  const [editing, setEditing] = useState<Category | 'new' | null>(null)
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setEditing(null) }}>
      <DialogContent className="sm:max-w-lg" data-testid="discussion-categories-dialog">
        <DialogHeader>
          <DialogTitle>Categories</DialogTitle>
          <DialogDescription>Optional groups for discussions, such as Announcements or Questions. Deleting one keeps its discussions.</DialogDescription>
        </DialogHeader>
        {editing ? <CategoryForm category={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />
          : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
          : !q.data ? <div className="space-y-2" aria-busy="true" aria-label="Loading categories">{[0, 1].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          : (
            <div className="space-y-3">
              {!q.data.length ? <EmptyState size="compact" icon={Tags} title="No categories yet">Discussions work without them.</EmptyState> : (
                <ul className="divide-y rounded-md border" data-testid="discussion-category-list">
                  {q.data.map((c) => <CategoryRow key={c.id} category={c} onEdit={() => setEditing(c)} />)}
                </ul>
              )}
              <Button variant="outline" size="sm" onClick={() => setEditing('new')} data-testid="discussion-category-new"><Plus />New category</Button>
            </div>
          )}
      </DialogContent>
    </Dialog>
  )
}

function CategoryRow({ category: c, onEdit }: { category: Category; onEdit: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const remove = async () => {
    const ok = await confirmDialog({ title: `Delete “${c.name}”?`, description: c.discussions ? `Its ${c.discussions} discussion${c.discussions === 1 ? '' : 's'} stay, without a category.` : 'No discussion uses it.', confirmLabel: 'Delete', destructive: true })
    if (!ok) return
    try { await discussionsApi(p.pid).deleteCategory(c.id); await invalidateDiscussions(qc, p.pid); toast.success('Category deleted') } catch (e) { toastError(e) }
  }
  return (
    <li className="flex items-center gap-2 px-3 py-2" data-testid="discussion-category-row">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-2">
          <CategoryBadge category={c} />
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{c.discussions} {c.discussions === 1 ? 'discussion' : 'discussions'}</span>
        </div>
        {c.description && <p className="truncate text-xs text-muted-foreground" title={c.description}>{c.description}</p>}
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${c.name}`} onClick={onEdit}><Pencil /></Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Delete ${c.name}`} onClick={() => void remove()}><Trash2 /></Button>
    </li>
  )
}

function CategoryForm({ category, onDone }: { category: Category | null; onDone: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [name, setName] = useState(category?.name ?? '')
  const [description, setDescription] = useState(category?.description ?? '')
  const [color, setColor] = useState<CategoryColor>(category?.color ?? 'blue')
  const [busy, setBusy] = useState(false)
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      const api = discussionsApi(p.pid)
      if (category) await api.updateCategory(category.id, { name, description, color })
      else await api.createCategory({ name, description, color })
      await invalidateDiscussions(qc, p.pid)
      toast.success(category ? 'Category saved' : 'Category created')
      onDone()
    } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <form onSubmit={save} className="space-y-4" data-testid="discussion-category-form">
      <div className="space-y-1.5">
        <Label htmlFor="dcat-name">Name</Label>
        <Input id="dcat-name" value={name} maxLength={60} autoFocus onChange={(e) => setName(e.target.value)} data-testid="discussion-category-name" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="dcat-description">Description</Label>
        <Input id="dcat-description" value={description} maxLength={300} placeholder="Optional" onChange={(e) => setDescription(e.target.value)} />
      </div>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">Colour</legend>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Colour">
          {CATEGORY_COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} title={c} onClick={() => setColor(c)}
              className={cn('flex size-8 items-center justify-center rounded-md border outline-none focus-visible:ring-3 focus-visible:ring-ring/50', color === c && 'border-foreground ring-2 ring-foreground/20')}>
              <span className={cn('size-4 rounded-sm', CATEGORY_SWATCH[c])} aria-hidden />
            </button>
          ))}
        </div>
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={busy || !name.trim()} data-testid="discussion-category-save">{busy && <Loader2 className="animate-spin" />}{category ? 'Save' : 'Create'}</Button>
      </div>
    </form>
  )
}
