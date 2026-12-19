// TES-817 (K2): the tabs of the dashboard being edited: each tab is a dashboard of its own, for everyone or for some
// roles. The bar switches between them, has the open tab's menu (name and who sees it, move, remove), Add tab, and
// "Shown to", which says who sees the open tab and opens the same dialog.
import { useState } from 'react'
import { ArrowLeft, ArrowRight, MoreHorizontal, Pencil, Plus, Trash2, Users } from 'lucide-react'
import type { DefinitionTab } from '@/lib/dashboards'
import { cn } from '@/lib/utils'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tip } from './tip'
import { SEES_ALL, listWords, tabName } from './model'

export function TabBar({ roles, org, tabs, active, problem, canAdd, onActive, onAdd, onEdit, onMove, onRemove }: {
  roles: Map<string, string>; org: boolean; tabs: DefinitionTab[]; active: string; problem: string | null; canAdd: boolean
  onActive: (key: string) => void; onAdd: () => void; onEdit: (key: string) => void; onMove: (by: -1 | 1) => void; onRemove: () => void
}) {
  const i = tabs.findIndex((t) => t.key === active)
  const tab = tabs[i]
  const who = tab.roles?.length ? listWords(tab.roles.map((r) => roles.get(r) ?? r)) : 'Everyone'
  const admins = org ? 'Administrators' : 'Owners and admins'
  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-2 border-b" data-testid="dashboard-editor-tabs">
      <Tabs value={active} onValueChange={onActive} className="min-w-0">
        <TabsList aria-label="Dashboards" className="max-w-full overflow-x-auto">
          {tabs.map((t, n) => (
            <TabsTrigger key={t.key} value={t.key} data-testid={`dashboard-editor-tab-${t.key}`} className={cn(problem === t.key && 'text-destructive')}>
              {tabName(t, n)}{t.roles?.length ? <Users className="size-3.5 opacity-60" aria-label="For some roles" /> : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <DropdownMenu>
        <Tip label="Rename, move or remove this tab">
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="mb-1" aria-label={`Actions of the ${tabName(tab, i)} tab`} data-testid="dashboard-editor-tab-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => onEdit(tab.key)} data-testid="dashboard-editor-tab-edit"><Pencil />Name and who sees it…</DropdownMenuItem>
          <DropdownMenuItem disabled={i === 0} onSelect={() => onMove(-1)}><ArrowLeft />Move left</DropdownMenuItem>
          <DropdownMenuItem disabled={i === tabs.length - 1} onSelect={() => onMove(1)}><ArrowRight />Move right</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" disabled={tabs.length <= 1} onSelect={onRemove} data-testid="dashboard-editor-tab-remove"><Trash2 />Remove tab</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Tip label="A tab is a dashboard of its own: for everyone, or only for some roles (a developers' tab, a marketing tab).">
        <Button variant="ghost" size="sm" className="mb-1" onClick={onAdd} disabled={!canAdd} data-testid="dashboard-editor-add-tab"><Plus />Add tab</Button>
      </Tip>
      <Tip label={`Who sees this tab. ${admins} see every tab; everyone sees only the widgets their role allows.`}>
        <Button variant="ghost" size="sm" className="mb-1 ml-auto font-normal text-muted-foreground" onClick={() => onEdit(tab.key)} data-testid="dashboard-editor-tab-who">
          <Users />Shown to: <span className="font-medium text-foreground">{who}</span>
        </Button>
      </Tip>
    </div>
  )
}

/** TES-817 (K2): a tab's name and who sees it: everyone, or the roles picked (admins always see every tab). */
export function TabDialog({ roles, org, tab, index, several, fresh, onClose }: { roles: Map<string, string>; org: boolean; tab: DefinitionTab; index: number; several: boolean; fresh: boolean; onClose: (next: Pick<DefinitionTab, 'title' | 'roles'> | null) => void }) {
  const [title, setTitle] = useState(tab.title ?? '')
  const [some, setSome] = useState(!!tab.roles?.length)
  const [picked, setPicked] = useState<string[]>(tab.roles ?? [])
  const [tried, setTried] = useState(false)
  const missingTitle = several && !title.trim()
  const missingRoles = some && !picked.length
  const apply = (e: React.FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (missingTitle || missingRoles) return
    onClose({ title: title.trim() || undefined, roles: some ? picked : undefined })
  }
  return (
    <Dialog open onOpenChange={(v) => !v && onClose(null)}>
      <DialogContent className="sm:max-w-md" data-testid="dashboard-tab-dialog">
        <form onSubmit={apply} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle>{fresh ? 'New tab' : `The ${tabName(tab, index)} tab`}</DialogTitle>
            <DialogDescription>A tab is a dashboard of its own. {org ? 'Administrators' : 'Owners and admins'} see every tab; others see the tabs for everyone and for their role.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="tab-title">Name</Label>
            <Input id="tab-title" value={title} maxLength={80} autoFocus onFocus={(e) => fresh && e.currentTarget.select()} onChange={(e) => setTitle(e.target.value)} aria-invalid={tried && missingTitle} data-testid="dashboard-tab-title" />
            {tried && missingTitle && <p className="text-xs text-destructive">Each tab of several needs a name.</p>}
          </div>
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Who sees it</legend>
            <RadioGroup value={some ? 'some' : 'everyone'} onValueChange={(v) => setSome(v === 'some')} className="gap-2">
              <Label className="flex items-center gap-2 font-normal"><RadioGroupItem value="everyone" data-testid="dashboard-tab-everyone" />Everyone in the {org ? 'organization' : 'project'}</Label>
              <Label className="flex items-center gap-2 font-normal"><RadioGroupItem value="some" data-testid="dashboard-tab-some" />Only some roles</Label>
            </RadioGroup>
            {some && (
              <ul className="grid grid-cols-2 gap-2 rounded-lg border p-3" aria-label="Roles">
                {[...roles].filter(([id]) => !SEES_ALL.has(id) || picked.includes(id)).map(([id, label]) => (
                  <li key={id}>
                    <Label className="flex items-center gap-2 font-normal">
                      <Checkbox checked={picked.includes(id)} onCheckedChange={(v) => setPicked((x) => (v ? [...x, id] : x.filter((r) => r !== id)))} data-testid={`dashboard-tab-role-${id}`} />
                      <span className="truncate">{label}</span>
                    </Label>
                  </li>
                ))}
              </ul>
            )}
            {tried && missingRoles && <p className="text-xs text-destructive">Pick at least one role, or show the tab to everyone.</p>}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onClose(null)}>Cancel</Button>
            <Button type="submit" data-testid="dashboard-tab-apply">Apply</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
