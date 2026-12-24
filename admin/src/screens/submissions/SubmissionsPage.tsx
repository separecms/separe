// WS-I (TES-113): Submissions for form submissions: form types → (per form key) → list → detail.
// Three panes on desktop (like the desk), one at a time on mobile. Keyboard: j/k move, x select, 1–9 set status, / search.
// submissions/<form>/settings is the form's settings page (2026-11-16, it was a sheet).
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { qk } from '@/lib/queries'
import { toast } from 'sonner'
import { Bot, Download, ExternalLink, FileIcon, FlaskConical, Inbox as InboxIcon, Layers, Loader2, Lock, MoreHorizontal, Paperclip, Plus, Settings2, Trash2, UserRound } from 'lucide-react'
import { useProject } from '@/lib/project'
import { api, studioHeaders } from '@/lib/api'
import { singleKeyBlocked, useMediaQuery, useShortcut } from '@/lib/hooks'
import { fullDate } from '@/lib/time'
import { namedType } from '@/lib/schema'
import { display as displayValue, titleSelectExpr } from '@/lib/preview'
import { canAddInStudio, formTypes, formsKey, label, sized, submissionsKey, updateSubmissions, useAllSubmissions, useAssetHref, useFormSummaries, useSubmission, useSubmissions, type FormStatus, type FormSummary, type Submission, type SubmissionPatch } from '@/lib/forms'
import { Pagination, useTableState } from '@/components/app/data-table'
import { BackButton } from '@/components/app/BackButton'
import { CountPill } from '@/components/app/CountPill'
import type { AssetDoc, FieldDef, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { EmptyState, NoMatches, ErrorState, Kbd, ScreenTitle } from '@/components/app/common'
import { RoleOff } from '@/components/app/RoleOff'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { StatusPicker, StatusPill } from '@/components/forms/PrivacyBits'
import { FormSettingsNotFound, FormSettingsPage } from '@/components/forms/FormSettingsPage'
import { FormBuilderSheet } from '@/components/forms/FormBuilder'
import { LeadStorageNote } from '@/components/forms/LeadStorageNote'
import { ConnectAgentDialog } from '@/components/agent/ConnectAgentDialog' // TES-517 (B13)
import { CopyButton } from '@/components/app/common'
import { withCode } from '@/components/app/code-text'
import { cn } from '@/lib/utils'
import { createDocument } from '@/screens/desk/actions' // TES-826
import { saveBlob } from '@/lib/download'
import { Avatar } from '@/fields/UserInput'
import { AssigneePicker, FollowUpChip, FollowUpInput, SubmissionNotes, useMemberName } from '@/components/forms/WorkQueue' // TES-486
import { formatBytes } from '@/lib/format'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ListHeader, useListDisplay, useListUrlState, type ListDisplay, type ListSort, type ListViewSpec } from '@/components/app/list-header' // TES-779
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { clientRows, type ClientDetails } from '@/components/client-details/ClientSummary' // TES-700
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776
import { PeriodPicker } from '@/components/app/filter-bar'
import { LIST_RANGES, useListPeriod } from '@/lib/list-period' // TES-799
import { groupRows, type ListDisplaySpec } from '@/lib/list-view' // TES-797

/** TES-799: the address of the list across every form (`submissions/all-forms`; a type name never has a hyphen). */
const ALL_FORMS = 'all-forms'


export function SubmissionsPage() {
  // The builder lives outside the branches below, so it stays open when the first form appears.
  const [creating, setCreating] = useState(false)
  return <><SubmissionsBody onCreate={() => setCreating(true)} /><FormBuilderSheet open={creating} onOpenChange={setCreating} /></>
}

function SubmissionsBody({ onCreate }: { onCreate: () => void }) {
  const p = useProject()
  const { type, id } = useParams()
  const [sp] = useSearchParams()
  const wide = useMediaQuery('(min-width: 1024px)')
  const summaries = useFormSummaries(p.papi, p.pid, p.ds, p.can('content:read'))
  const navigate = useNavigate()
  const first = summaries.data?.[0]?.type
  useEffect(() => { if (!type && first && wide) navigate(p.to('submissions', first), { replace: true }) }, [type, first, wide])

  // 0.12.1: one page heading in every state; the visible titles are pane titles (h2), as on the desk.
  const title = <ScreenTitle>Submissions</ScreenTitle>
  // TES-472: forms exist but this role reads none of them (a translator scoped to posts): say so, not "no forms yet".
  const forms = formTypes(p.schema)
  // TES-865: submissions are visitors' personal data: a role without content:private-fields (a viewer) reads none.
  if (forms.length && !forms.some((t) => p.canReadType(t.name))) {
    return <RoleOff title="Submissions">{p.can('content:private-fields')
      ? <>Form submissions are private to the team members whose role may read them. Ask a project owner or admin for a role that reads {forms.length === 1 ? `the form ${forms[0].title ?? forms[0].name}` : 'the website’s forms'}.</>
      : <>Form submissions hold your visitors’ personal data, so viewers do not read them. Ask a project owner or admin for a role that reads personal data (contributor, editor or above, or a custom role with Private fields).</>}</RoleOff>
  }
  if (summaries.error) return <>{title}<ErrorState className="m-6" error={summaries.error} onRetry={() => summaries.refetch()} /></>
  if (summaries.isLoading) return <>{title}<div className="space-y-2 p-6" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-72" />)}</div></>
  if (!summaries.data?.length) return <>{title}<NoForms onCreate={onCreate} /></>
  // TES-799: All forms opens a submission in place; its form is the `form` parameter.
  const all = type === ALL_FORMS
  const formType = all ? sp.get('form') ?? undefined : type
  const summary = summaries.data.find((s) => s.type === formType)
  const typeDef = formType ? namedType(p.schema, formType) : undefined
  if (type && !all && id === 'settings') return summary ? <FormSettingsPage key={type} form={summary} /> : <FormSettingsNotFound type={type} />
  const list = all ? <AllFormsList forms={summaries.data} selected={id} />
    : summary && typeDef ? <SubmissionList summary={summary} typeDef={typeDef} selected={id} /> : <EmptyState className="h-full" icon={InboxIcon} title="Pick a form" />
  const detail = summary && typeDef && id ? <SubmissionDetail key={id} typeDef={typeDef} id={id} summary={summary} /> : <EmptyState className="h-full" icon={InboxIcon} title="Select a submission">Use <Kbd>j</Kbd> / <Kbd>k</Kbd> to move through the list.</EmptyState>
  // 0.17: creating a form here is a live schema change: only when the schema is edited live (else defineForm in code).
  const pane = <FormsPane forms={summaries.data} onCreate={p.can('schema:write') && p.schemaOwner === 'live' ? onCreate : undefined} />
  if (!wide) return <div className="h-full overflow-hidden">{title}{id ? detail : type ? list : pane}</div>
  return (
    <>{title}<ResizablePanelGroup orientation="horizontal" className="h-full">
      <ResizablePanel defaultSize={280} minSize={200} maxSize={360}>{pane}</ResizablePanel>
      <ResizableHandle />
      <ResizablePanel defaultSize={420} minSize={320} maxSize={640}>{list}</ResizablePanel>
      <ResizableHandle />
      <ResizablePanel minSize={380}>{detail}</ResizablePanel>
    </ResizablePanelGroup></>
  )
}

const AGENT_PROMPT = 'Read the contact form on my website and define it with defineForm in the frontend\'s Separe schema, with the same fields and validation. Run `separe schema deploy --dry-run`, then deploy. Then submit the form with client.forms.submit, check it in the browser with validateForm, and send a test submission. (Without a schema in code, use create_form.)'

/** No form yet: create one here, or let an agent read the website's form and set it up. */
function NoForms({ onCreate }: { onCreate: () => void }) {
  const p = useProject()
  const canCreate = p.can('schema:write')
  const live = p.schemaOwner === 'live' // else forms are defineForm in the website's code, as in FormsPane
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl space-y-6 px-4 py-10 sm:py-16">
        <div className="space-y-2 text-center">
          <span className="mx-auto flex size-11 items-center justify-center rounded-full bg-muted"><InboxIcon className="size-5 text-muted-foreground" /></span>
          <h2 className="text-lg font-semibold">Collect form submissions</h2>
          <p className="text-sm text-muted-foreground">Contact requests, sign-ups, applications: every submission from your website arrives here, checked against your form's rules and stored privately.</p>
        </div>
        {canCreate ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {live ? (
              <div className="flex flex-col gap-3 rounded-lg border p-4">
                <div className="space-y-1"><h3 className="text-sm font-medium">Create a form</h3><p className="text-sm text-muted-foreground">Enter your form's fields and rules, or paste its HTML. You get the address and the code for your website.</p></div>
                <Button className="mt-auto self-start" onClick={onCreate}><Plus />Create a form</Button>
              </div>
            ) : (
              <div className="flex flex-col gap-3 rounded-lg border p-4" data-testid="forms-in-code">
                <div className="space-y-1"><h3 className="text-sm font-medium">Add a form in the code</h3><p className="text-sm text-muted-foreground">This project's content types are managed in the website's code (<code>separe.config.ts</code>). Add the form there with <code>defineForm</code> and deploy it with <code>separe schema deploy</code>. It then shows here.</p></div>
              </div>
            )}
            <div className="flex flex-col gap-3 rounded-lg border p-4">
              <div className="space-y-1"><h3 className="flex items-center gap-1.5 text-sm font-medium"><Bot className="size-4" />Let an agent set it up</h3><p className="text-sm text-muted-foreground">An agent connected to this project can read the form in your website's code and create it with the same fields. Ask it:</p></div>
              <div className="relative rounded-md bg-muted/50 p-2.5 pr-10 text-xs">“{withCode(AGENT_PROMPT)}”<CopyButton text={AGENT_PROMPT} size="icon-sm" variant="ghost" className="absolute top-1 right-1" label="Copy prompt" /></div>
              <ConnectAgentDialog><Button variant="outline" size="sm" className="mt-auto self-start">Connect an agent</Button></ConnectAgentDialog>
            </div>
          </div>
        ) : <EmptyState variant="card" size="compact" title="No forms yet.">Ask a project admin or developer to create one.</EmptyState>}
        <LeadStorageNote />
      </div>
    </div>
  )
}

function FormsPane({ forms, onCreate }: { forms: FormSummary[]; onCreate?: () => void }) {
  const p = useProject()
  const { type } = useParams()
  const [sp] = useSearchParams()
  const mineView = type === ALL_FORMS && sp.get('assignee') === 'me'
  const assignedToMe = forms.reduce((n, f) => n + (f.assignedToMe ?? 0), 0)
  // 0.16 WS-J: both numbers are labelled ("3 new", then the total), at 375 px they were two bare numbers.
  const item = (to: string, active: boolean, title: string, count: number, unread: number, newLabel: string, indent = false, Icon = InboxIcon, testId?: string) => (
    <Link to={to} aria-current={active ? 'page' : undefined} data-testid={testId}
      className={cn('flex min-h-8 items-center gap-2 rounded-md px-2.5 py-1 text-sm transition-colors max-md:min-h-10', indent && 'pl-8 text-[13px]',
        active ? 'bg-accent font-medium text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}>
      {!indent && <Icon className="size-4 shrink-0" />}
      {/* TES-820: a long form name wraps to a second line instead of losing its end ("Consultation req…"). */}
      <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]" title={title}>{title}</span>
      {unread > 0 && <CountPill count={unread} tone="primary" className="max-w-28" data-testid="submissions-unread"><span className="truncate leading-4">{unread} {newLabel}</span></CountPill>}
      <span className="min-w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground" title={`${count} ${count === 1 ? 'submission' : 'submissions'} in total`}>{count}<span className="sr-only"> in total</span></span>
    </Link>
  )
  return (
    <div className="flex h-full flex-col bg-muted/20">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <h2 className="flex-1 text-sm font-semibold">Submissions</h2>
        <Tooltip><TooltipTrigger asChild><Lock className="size-3.5 text-muted-foreground" aria-label="Private data" /></TooltipTrigger><TooltipContent className="max-w-64">Stored privately: never visible to the website or the public API.</TooltipContent></Tooltip>
        {onCreate && <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Create a form" onClick={onCreate}><Plus /></Button></TooltipTrigger><TooltipContent>Create a form</TooltipContent></Tooltip>}
      </div>
      <nav aria-label="Forms" className="flex-1 space-y-3 overflow-y-auto p-2">
        {/* TES-799: one list across every form; TES-800: "Assigned to me" is one view across the forms, in its URL. */}
        <div className="space-y-0.5 border-b pb-2" data-testid="submissions-views">
          {forms.length > 1 && item(p.to('submissions', ALL_FORMS), type === ALL_FORMS && !mineView, 'All forms', forms.reduce((n, f) => n + f.total, 0), 0, '', false, Layers, 'inbox-all-forms')}
          {item(`${p.to('submissions', ALL_FORMS)}?assignee=me`, mineView, 'Assigned to me', assignedToMe, 0, '', false, UserRound, 'inbox-mine')}
        </div>
        {forms.map((f) => {
          const first = f.statuses[0]?.value
          const newLabel = label(f.statuses[0]?.title, p.defaultLocale, first || 'new').toLowerCase()
          return (
            <div key={f.type} className="space-y-0.5">
              {item(p.to('submissions', f.type), type === f.type, f.title, f.total, f.unread, newLabel)}
            </div>
          )
        })}
      </nav>
      {onCreate && <div className="border-t p-2"><Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={onCreate}><Plus />Create a form</Button></div>}
      <p className="border-t p-3 text-xs text-muted-foreground">Submissions from your website's forms, private to your team: never visible to the website or the public API.</p>
    </div>
  )
}

/** Title + subtitle of a submission from its preview config, else from name/email-ish fields. */
function heading(t: TypeDef, d: Submission): { title: string; subtitle: string; excerpt: string } {
  const str = (k?: string) => (k && typeof d[k] === 'string' ? (d[k] as string) : '')
  const sel = t.preview?.select
  const strings = t.fields.filter((f) => ['string', 'email', 'text'].includes(f.type)).map((f) => str(f.name)).filter(Boolean)
  const title = str(sel?.title) || strings[0] || 'Submission'
  const subtitle = str(sel?.subtitle) || strings.find((s) => s !== title) || ''
  // WS-C (0.12): the key content at a glance: the first long-text value (the message), else the next short values.
  const long = t.fields.filter((f) => f.type === 'text').map((f) => str(f.name)).find(Boolean)
  const rest = t.fields.filter((f) => ['string', 'number', 'date', 'url'].includes(f.type)).map((f) => (d[f.name] == null || d[f.name] === '' ? '' : String(d[f.name])))
    .filter((v) => v && v !== title && v !== subtitle).slice(0, 3).join(' · ')
  return { title, subtitle, excerpt: (long || rest).replace(/\s+/g, ' ').slice(0, 160) }
}

/**
 * TES-779: the list's view in the URL. The status is a view (the tabs above the header: All first, plain counts; one at
 * a time, as the API takes one); the list header holds the search and the filters: who it is assigned to (me, nobody,
 * anyone) and whether a follow-up is due. The sort is useTableState's. The URL keys are the API's (status, assignee, due, q).
 */
const QUEUE_VALUES = [{ value: 'me', label: 'Assigned to me' }, { value: 'none', label: 'Unassigned' }, { value: 'any', label: 'Assigned to anyone' }]
const SORTS: ListSort[] = [{ id: 'received', label: 'Received', kind: 'time' }, { id: 'followUp', label: 'Follow-up date', kind: 'time', firstOrder: 'asc' }, { id: 'status', label: 'Status', kind: 'text', firstOrder: 'asc' }]
const QUEUE_DIMS = [
  { id: 'assignee', label: 'Assignee', hint: 'Who works on it', single: true, values: QUEUE_VALUES },
  { id: 'due', label: 'Follow-up', hint: 'A follow-up date that has come', single: true, values: [{ value: '1', label: 'Follow-up due' }] },
]
/** TES-797: what a row shows (Display › Properties) and how the rows group. `form` is the All forms list's. */
const ROW_PROPS = [
  { id: 'details', label: 'Details' }, { id: 'excerpt', label: 'Message' }, { id: 'received', label: 'Received' }, { id: 'status', label: 'Status' },
  { id: 'assignee', label: 'Assignee' }, { id: 'followUp', label: 'Follow-up' }, { id: 'files', label: 'Attachments' },
]
const FORM_DISPLAY = { groups: [{ id: 'status', label: 'Status' }, { id: 'assignee', label: 'Assignee' }], properties: ROW_PROPS } satisfies ListDisplaySpec
const ALL_DISPLAY = { groups: [{ id: 'form', label: 'Form' }, { id: 'status', label: 'Status' }, { id: 'assignee', label: 'Assignee' }], properties: [{ id: 'form', label: 'Form' }, ...ROW_PROPS] } satisfies ListDisplaySpec

/**
 * TES-799: the form's fields a list filters by (the server's filterFields, src/forms/submissions.ts): its text fields and
 * its select fields (one value, or several of a list). URL and API parameter: `field.<name>=a,b`.
 */
function filterFieldsOf(t: TypeDef): { name: string; title: string; options?: { value: string; label: string }[] }[] {
  const listOf = (o: unknown) => {
    const list = (o as { list?: unknown } | undefined)?.list
    return Array.isArray(list) ? list.map((x) => (typeof x === 'string' ? { value: x, label: x } : { value: String(x?.value ?? ''), label: String(x?.title ?? x?.value ?? '') })).filter((x) => x.value) : undefined
  }
  return t.fields.filter((f) => !f.readOnly && !f.hidden).flatMap((f) => {
    if (f.type === 'string') return [{ name: f.name, title: f.title ?? f.name, options: listOf(f.options) }]
    if (f.type === 'array' && f.of?.length === 1 && f.of[0].type === 'string' && listOf(f.options)) return [{ name: f.name, title: f.title ?? f.name, options: listOf(f.options) }]
    return []
  })
}

function SubmissionList({ summary, typeDef, selected }: { summary: FormSummary; typeDef: TypeDef; selected?: string }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [sp, setSp] = useSearchParams()
  const statuses = summary.statuses
  const fieldDefs = useMemo(() => filterFieldsOf(typeDef), [typeDef])
  const spec = useMemo(() => ({ dims: [
    ...QUEUE_DIMS,
    ...fieldDefs.map((f) => ({ id: `field.${f.name}`, label: f.title, hint: f.options ? 'A choice of the form' : 'What the sender typed', ...(f.options ? { values: f.options } : {}) })),
  ] }) satisfies ListViewSpec, [fieldDefs])
  const v = useListUrlState(spec)
  const period = useListPeriod() // TES-799: when it was received (Any time by default)
  const display = useListDisplay(FORM_DISPLAY) // TES-797
  const fields = useMemo(() => Object.fromEntries(fieldDefs.flatMap((f) => (v.dims[`field.${f.name}`]?.in.length ? [[f.name, v.dims[`field.${f.name}`]!.in]] : []))), [fieldDefs, v.dims])
  const status = statuses.some((s) => s.value === sp.get('status')) ? sp.get('status')! : 'all'
  const setStatusView = (value: string) => setSp((cur) => { const n = new URLSearchParams(cur); if (value === 'all') n.delete('status'); else n.set('status', value); n.delete('page'); return n }, { replace: true })
  // TES-486: the work queue (URL: ?assignee=me|none|any, ?due=1); a due list reads best by its follow-up date.
  const assignee = v.dims.assignee?.in[0]
  const due = !!v.dims.due
  const memberName = useMemberName()
  const [sel, setSel] = useState<Set<string>>(new Set())
  // TES-776: the form, the work queue and status (in the URL), the search, the open submission and the selected ones.
  useAssistantLocation({ screen: 'submissions', label: `Submissions › ${typeDef.title ?? typeDef.name}`, selection: sel, params: { type: typeDef.name, search: v.q, submission: selected } })
  const [busy, setBusy] = useState(false)
  // TES-364: the server filters (status, search, queue), sorts and pages; page, page size and sort live in the URL.
  const t = useTableState({ defaultSort: due ? 'followUp' : 'received', defaultOrder: due ? 'asc' : 'desc', resetOn: [typeDef.name, status, v.query, period.query] })
  const q = useSubmissions(p.papi, p.pid, p.ds, typeDef.name, { status: status === 'all' ? undefined : status, q: v.q || undefined, ...t.query, ...(due ? { due: true } : {}), ...(assignee ? { assignee } : {}),
    ...period.query, fields, facets: fieldDefs.length > 0 })
  const statusOf = (d: Submission) => d._submission?.status ?? statuses[0]?.value
  // TES-797: grouped rows are reordered, so J / K follow what is shown.
  const groupKey = (d: Submission) => (display.group === 'assignee' ? d._submission?.assignee ?? '' : statusOf(d) ?? '')
  const rows = useMemo(() => { const r = q.data?.submissions ?? []; return display.group ? groupRows(r, groupKey).rows : r }, [q.data, display.group]) // eslint-disable-line react-hooks/exhaustive-deps
  const fieldFacets = (dim: string) => {
    if (!dim.startsWith('field.')) return undefined
    const f = fieldDefs.find((x) => `field.${x.name}` === dim)
    return q.data?.facets?.[dim.slice(6)]?.map((x) => ({ value: x.value, label: f?.options?.find((o) => o.value === x.value)?.label ?? x.value, count: x.count }))
  }
  const counts = q.data?.counts ?? {}
  const allCount = Object.values(counts).reduce((n, x) => n + x, 0)
  useEffect(() => setSel(new Set()), [status, typeDef.name])
  const canEdit = p.can('content:publish')
  const qs = (extra: Record<string, string | null>) => { const n = new URLSearchParams(sp); for (const [k, v] of Object.entries(extra)) v === null ? n.delete(k) : n.set(k, v); return n.toString() ? `?${n}` : '' }
  const open = (d: Submission) => navigate(p.to('submissions', typeDef.name, d._id) + qs({}))

  // TES-787: status and assignee show at once (optimistic), roll back on a refusal, and offer Undo.
  const setStatus = (ids: string[], value: string) => updateSubmissions(qc, p.papi, p.pid, p.ds, typeDef.name, ids, { status: value }, {
    failed: ids.length === 1 ? 'Could not change the status' : 'Could not change the statuses', unsetStatus: statuses[0]?.value,
    done: ids.length === 1 ? `Marked as ${label(statuses.find((s) => s.value === value)?.title, p.defaultLocale, value)}` : `${ids.length} submissions updated`,
  })
  // TES-486: assign the selected submissions (or nobody).
  const assign = (ids: string[], assignee: string | null) => updateSubmissions(qc, p.papi, p.pid, p.ds, typeDef.name, ids, { assignee }, {
    failed: assignee ? 'Could not assign' : 'Could not unassign',
    done: assignee ? `Assigned ${ids.length === 1 ? '' : `${ids.length} submissions `}to ${memberName(assignee) === 'You' ? 'you' : memberName(assignee)}` : ids.length === 1 ? 'Unassigned' : `${ids.length} submissions unassigned`,
  })
  const remove = async (ids: string[]) => {
    if (!(await confirmDialog({ title: `Delete ${ids.length === 1 ? 'this submission' : `${ids.length} submissions`} permanently?`, destructive: true, confirmLabel: 'Delete permanently',
      description: 'The submission, its history and its private attachments are erased. This cannot be undone.' }))) return
    setBusy(true)
    try {
      await api(`${p.papi.base}/forms/${p.ds}/${typeDef.name}/submissions/delete`, { body: { ids } })
      toast.success(ids.length === 1 ? 'Submission deleted' : `${ids.length} submissions deleted`)
      setSel(new Set())
      await Promise.all([qc.invalidateQueries({ queryKey: submissionsKey(p.pid, p.ds, typeDef.name) }), qc.invalidateQueries({ queryKey: formsKey(p.pid, p.ds) })])
      if (selected && ids.includes(selected)) navigate(p.to('submissions', typeDef.name) + qs({}))
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const exportAs = async (format: 'csv' | 'json') => {
    try {
      // TES-799: the export follows the search, the period and the field filters too.
      const params = new URLSearchParams({ format, ...(status !== 'all' ? { status } : {}), ...(assignee ? { assignee } : {}), ...(due ? { due: 'true' } : {}), ...(v.q ? { q: v.q } : {}), ...period.query,
        ...Object.fromEntries(Object.entries(fields).map(([k, x]) => [`field.${k}`, x.join(',')])) })
      const res = await fetch(`${p.papi.base}/forms/${p.ds}/${typeDef.name}/export?${params}`, { credentials: 'same-origin', headers: studioHeaders('', 'studio.submissions.export') })
      if (!res.ok) throw new Error(`Export failed (${res.status})`)
      saveBlob(await res.blob(), `${typeDef.name}-${new Date().toISOString().slice(0, 10)}.${format}`)
    } catch (e) { toastError(e) }
  }

  // keyboard
  const idx = rows.findIndex((d) => d._id === selected)
  // TES-786: the registry's keys and single-key rules (lib/shortcuts.ts, lib/hooks.ts).
  useShortcut('list.next', (e) => { e.preventDefault(); const d = rows[Math.min(idx + 1, rows.length - 1)]; if (d) open(d) })
  useShortcut('list.prev', (e) => { e.preventDefault(); const d = rows[Math.max(idx - 1, 0)]; if (d) open(d) })
  useShortcut('list.select', (e) => { if (!selected) return; e.preventDefault(); setSel((s) => { const n = new Set(s); n.has(selected) ? n.delete(selected) : n.add(selected); return n }) })
  const statusKey = useRef<(e: KeyboardEvent) => void>(() => {})
  statusKey.current = (e) => {
    const n = Number(e.key)
    if (!Number.isInteger(n) || n < 1 || n > 9 || e.metaKey || e.ctrlKey || e.altKey || singleKeyBlocked(e) || !canEdit || !selected || !statuses[n - 1]) return
    e.preventDefault()
    setStatus([selected], statuses[n - 1].value)
  }
  useEffect(() => { const on = (e: KeyboardEvent) => statusKey.current(e); window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on) }, [])

  const count = (s: FormStatus) => (counts[s.value] ?? 0) + (s.value === statuses[0]?.value && s.value !== 'new' ? counts.new ?? 0 : 0)
  const allChecked = rows.length > 0 && rows.every((d) => sel.has(d._id))
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <BackButton to={p.to('submissions')} label="Back to forms" className="lg:hidden" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{summary.title}<span className="ml-2 font-normal text-muted-foreground tabular-nums">{allCount}</span></h2>
        {canAddInStudio(typeDef, p.can) && <AddSubmissionButton typeDef={typeDef} />}
        <DropdownMenu>
          <Tooltip><TooltipTrigger asChild><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Export"><Download /></Button></DropdownMenuTrigger></TooltipTrigger><TooltipContent>Export</TooltipContent></Tooltip>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel className="text-xs text-muted-foreground">Export {status === 'all' && !v.count && !period.active ? 'all' : 'filtered'}</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => exportAs('csv')}>CSV (Excel, Sheets)</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => exportAs('json')}>JSON</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" asChild><Link to={p.to('submissions', typeDef.name, 'settings') + qs({})} aria-label="Form settings" data-testid="form-settings-link"><Settings2 /></Link></Button></TooltipTrigger><TooltipContent>Form settings & snippets</TooltipContent></Tooltip>
      </div>
      {/* TES-779: the status views, then the list header: search, Filter (assignee, follow-up) with chips, Display (the
          sort) and Copy link; a selection swaps the header's row for the bulk bar. */}
      <div className="shrink-0 space-y-2 border-b px-2 pt-1 pb-2">
        <div className="overflow-x-auto">
          <Tabs value={status} onValueChange={setStatusView}>
            <TabsList variant="line" className="h-8" aria-label="Status" data-testid="submissions-status-views">
              <TabsTrigger value="all" className="text-xs">All <span className="ml-1 font-normal text-muted-foreground tabular-nums">{allCount}</span></TabsTrigger>
              {statuses.map((s) => <TabsTrigger key={s.value} value={s.value} className="text-xs">{label(s.title, p.defaultLocale, s.value)}<span className="ml-1 font-normal text-muted-foreground tabular-nums">{count(s)}</span></TabsTrigger>)}
            </TabsList>
          </Tabs>
        </div>
        <ListHeader id="submissions" compact view={v} dims={spec.dims} facets={fieldFacets} search={{ placeholder: 'Search submissions…', label: 'Search submissions' }}
          leading={<PeriodPicker value={period.value} ranges={LIST_RANGES} anyTime compact onChange={period.set} />}
          sort={{ state: t, options: SORTS, defaultSort: due ? 'followUp' : 'received', defaultOrder: due ? 'asc' : 'desc' }} display={display}
          selection={canEdit ? { count: sel.size, total: rows.length, onSelectAll: () => setSel(new Set(rows.map((d) => d._id))), onClear: () => setSel(new Set()), testId: 'submissions-selection', actions: (<>
            <AssigneePicker compact value={undefined} label="Assign the selected submissions" onChange={(a) => assign([...sel], a)} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="sm" variant="outline" className="h-7">Mark as…</Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">{statuses.map((s) => <DropdownMenuItem key={s.value} onSelect={() => setStatus([...sel], s.value)}><StatusPill status={s.value} statuses={statuses} locale={p.defaultLocale} /></DropdownMenuItem>)}</DropdownMenuContent>
            </DropdownMenu>
            <Button size="sm" variant="outline" className="h-7 text-destructive" onClick={() => remove([...sel])} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Trash2 />}Delete</Button>
          </>) } : undefined} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {q.error ? <ErrorState className="m-3" error={q.error} onRetry={() => q.refetch()} />
          : q.isLoading ? <div className="space-y-1 p-2">{Array.from({ length: 8 }, (_, i) => <div key={i} className="flex items-center gap-3 p-2"><Skeleton className="size-4 rounded" /><div className="flex-1 space-y-1.5"><Skeleton className="h-3.5 w-3/5" /><Skeleton className="h-3 w-2/5" /></div></div>)}</div>
          : rows.length === 0 ? (v.q || Object.keys(fields).length || period.active ? <NoMatches query={v.q} filtered={!!Object.keys(fields).length || period.active} onClear={() => { v.clearAll(); period.clear() }} />
            : assignee || due ?<EmptyState icon={InboxIcon} title="Nothing here" action={<Button size="sm" variant="outline" onClick={v.clearAll}>Show every submission</Button>}>{assignee === 'me' ? 'Nothing is assigned to you.' : assignee === 'none' ? 'Every submission has someone on it.' : assignee === 'any' ? 'Nothing is assigned yet.' : 'No follow-up is due.'}</EmptyState>
            : <EmptyState icon={InboxIcon} title={status === 'all' ? 'No submissions yet' : 'Nothing here'} action={status === 'all' ? undefined : <Button size="sm" variant="outline" onClick={() => setStatusView('all')}>Show every status</Button>}>{status === 'all' ? 'New submissions from your website appear here. Open “Form settings” for the endpoint and snippets.' : 'No submissions with this status.'}</EmptyState>)
          : (
            <ul role="list" className={cn('p-1.5', q.isPlaceholderData && 'opacity-60 transition-opacity')}>
              {canEdit && <li className="flex items-center gap-3 px-2 pb-1"><Checkbox checked={allChecked} onCheckedChange={(v) => setSel(v === true ? new Set(rows.map((d) => d._id)) : new Set())} aria-label="Select all" /><span className="text-xs text-muted-foreground">Select all</span></li>}
              {rows.map((d, i) => (
                <Fragment key={d._id}>
                  {display.group && (i === 0 || groupKey(rows[i - 1]) !== groupKey(d)) && (
                    <GroupHeading>{display.group === 'assignee' ? (d._submission?.assignee ? memberName(d._submission.assignee) : 'Unassigned') : <StatusPill status={statusOf(d)} statuses={statuses} locale={p.defaultLocale} />}</GroupHeading>
                  )}
                  <SubmissionRow d={d} typeDef={typeDef} statuses={statuses} display={display} to={p.to('submissions', typeDef.name, d._id) + qs({})} active={selected === d._id}
                    check={canEdit ? { checked: sel.has(d._id), onChange: (on) => setSel((s) => { const n = new Set(s); if (on) n.add(d._id); else n.delete(d._id); return n }) } : undefined} />
                </Fragment>
              ))}
            </ul>
          )}
      </div>
      {!q.error && (q.data?.total ?? 0) > 0 && (
        <Pagination className="shrink-0 border-t px-3 py-2" page={t.page} pageSize={t.pageSize} total={q.data?.total} pageSizes={[25, 50, 100]} onPage={t.setPage} onPageSize={t.setPageSize} itemLabel="submissions" busy={q.isFetching} />
      )}
    </div>
  )
}

/** A group's heading row in a submissions list (Display › Group by). */
/**
 * TES-826: a submission added by hand (a phone call, a visit), for project admins when the form allows it
 * (`form.studioCreate`). It opens in the editor as a draft; "Add submission" there puts it in this list.
 */
function AddSubmissionButton({ typeDef }: { typeDef: TypeDef }) {
  const p = useProject()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const add = async () => {
    setBusy(true)
    try { navigate(p.to('content', typeDef.name, await createDocument(p, typeDef.name))) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Tooltip><TooltipTrigger asChild>
      <Button variant="ghost" size="icon-sm" onClick={add} disabled={busy} aria-label="Add a submission by hand" data-testid="submission-new">{busy ? <Loader2 className="animate-spin" /> : <Plus />}</Button>
    </TooltipTrigger><TooltipContent>Add a submission by hand</TooltipContent></Tooltip>
  )
}

function GroupHeading({ children }: { children: ReactNode }) {
  return <li className="flex items-center gap-2 px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground first:pt-1" data-testid="submissions-group">{children}</li>
}

/**
 * One submission in a list (a form's, or All forms): its title (bold while it is new), the details, the message, and
 * the received time, attachments, follow-up, assignee and status, each shown as Display › Properties says. TES-800: the
 * bolder title and the form's count say what is new; the unread dot is part of the Classic style only (data-calm-hide).
 */
function SubmissionRow({ d, typeDef, statuses, display, to, active, check, formTitle }: {
  d: Submission; typeDef: TypeDef; statuses: FormStatus[]; display: ListDisplay; to: string; active: boolean
  check?: { checked: boolean; onChange: (on: boolean) => void }
  /** All forms: the submission's form. */
  formTitle?: string
}) {
  const p = useProject()
  const memberName = useMemberName()
  const h = heading(typeDef, d)
  const m = d._submission ?? {}
  const status = m.status ?? statuses[0]?.value
  const isNew = status === statuses[0]?.value
  const show = display.visible
  return (
    <li className={cn('group flex items-center gap-3 rounded-md px-2 py-1.5 transition-colors', active ? 'bg-accent' : 'hover:bg-accent/60')} data-testid="submission-row" data-unread={isNew ? 'true' : undefined}>
      {check && <Checkbox checked={check.checked} onCheckedChange={(v) => check.onChange(v === true)} aria-label={`Select ${h.title}`} />}
      <Link to={to} aria-current={active ? 'page' : undefined} className="flex min-w-0 flex-1 items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className={cn('flex min-w-0 items-center gap-1.5 text-sm', isNew ? 'font-semibold' : 'font-medium text-foreground/90')}>
            {isNew && <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden data-testid="submission-unread-dot" data-calm-hide="" />}
            <span className="truncate">{h.title}</span>
            {m.test && <span className="shrink-0 rounded border px-1 text-[10px] font-medium text-muted-foreground">Test</span>}
            {formTitle && show('form') && <span className="shrink-0 rounded border px-1 text-[10px] font-normal text-muted-foreground" data-testid="submission-form">{formTitle}</span>}
          </span>
          {show('details') && <span className="block truncate text-xs text-muted-foreground">{[h.subtitle, m.formTitle, m.page].filter(Boolean).join(' · ') || ' '}</span>}
          {show('excerpt') && h.excerpt && <span className="mt-0.5 block truncate text-xs text-foreground/70">{h.excerpt}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          {show('received') && <TimeAgo date={m.receivedAt ?? d._createdAt} className="text-[11px] text-muted-foreground tabular-nums" />}
          <span className="flex items-center gap-1">
            {show('files') && (m.files?.length ?? 0) > 0 && <Paperclip className="size-3 text-muted-foreground" aria-label="Has attachments" />}
            {show('followUp') && m.followUp && <FollowUpChip date={m.followUp} />}
            {show('assignee') && m.assignee && <span title={`Assigned to ${memberName(m.assignee)}`}><Avatar id={m.assignee} name={memberName(m.assignee) || '?'} className="size-4 text-[8px]" /><span className="sr-only">Assigned to {memberName(m.assignee)}</span></span>}
            {show('status') && <StatusPill status={status} statuses={statuses} locale={p.defaultLocale} />}
          </span>
        </span>
      </Link>
    </li>
  )
}

/**
 * TES-799: every form's submissions in one list (`submissions/all-forms`): one search, the period, who it is assigned
 * to and the follow-up (GET …/forms/:dataset/submissions; the same filters as list_submissions without a type). A row
 * opens in place (its form is `?form=`). TES-800: "Assigned to me" is this list with assignee=me.
 * Status changes and deletions stay in each form's own list, where its statuses are.
 */
function AllFormsList({ forms, selected }: { forms: FormSummary[]; selected?: string }) {
  const p = useProject()
  const navigate = useNavigate()
  const [sp] = useSearchParams()
  const spec = useMemo(() => ({ dims: QUEUE_DIMS }) satisfies ListViewSpec, [])
  const v = useListUrlState(spec)
  const period = useListPeriod()
  const display = useListDisplay(ALL_DISPLAY)
  const memberName = useMemberName()
  const assignee = v.dims.assignee?.in[0]
  const due = !!v.dims.due
  const t = useTableState({ defaultSort: due ? 'followUp' : 'received', defaultOrder: due ? 'asc' : 'desc', resetOn: [v.query, period.query] })
  const q = useAllSubmissions(p.papi, p.pid, p.ds, { q: v.q || undefined, ...t.query, ...(due ? { due: true } : {}), ...(assignee ? { assignee } : {}), ...period.query })
  const byType = useMemo(() => new Map(forms.map((f) => [f.type, f])), [forms])
  const types = useMemo(() => new Map(forms.map((f) => [f.type, namedType(p.schema, f.type)])), [forms, p.schema])
  const statusOf = (d: Submission) => d._submission?.status ?? byType.get(d._type)?.statuses[0]?.value ?? ''
  const groupKey = (d: Submission) => (display.group === 'form' ? d._type : display.group === 'assignee' ? d._submission?.assignee ?? '' : `${d._type}\u0000${statusOf(d)}`)
  const rows = useMemo(() => { const r = (q.data?.submissions ?? []).filter((d) => types.get(d._type)); return display.group ? groupRows(r, groupKey).rows : r }, [q.data, display.group, types]) // eslint-disable-line react-hooks/exhaustive-deps
  const mine = assignee === 'me'
  useAssistantLocation({ screen: 'submissions', label: mine ? 'Submissions › Assigned to me' : 'Submissions › All forms', params: { search: v.q, submission: selected } })
  const qs = (extra: Record<string, string | null>) => { const n = new URLSearchParams(sp); for (const [k, x] of Object.entries(extra)) if (x === null) n.delete(k); else n.set(k, x); return n.toString() ? `?${n}` : '' }
  const href = (d: Submission) => p.to('submissions', ALL_FORMS, d._id) + qs({ form: d._type })
  const idx = rows.findIndex((d) => d._id === selected)
  useShortcut('list.next', (e) => { e.preventDefault(); const d = rows[Math.min(idx + 1, rows.length - 1)]; if (d) navigate(href(d)) })
  useShortcut('list.prev', (e) => { e.preventDefault(); const d = rows[Math.max(idx - 1, 0)]; if (d) navigate(href(d)) })
  const filtered = !!(v.q || v.count || period.active)
  const total = q.data?.total
  return (
    <div className="flex h-full flex-col" data-testid="submissions-all-forms">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <BackButton to={p.to('submissions')} label="Back to forms" className="lg:hidden" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{mine ? 'Assigned to me' : 'All forms'}{total !== undefined && <span className="ml-2 font-normal text-muted-foreground tabular-nums">{total}</span>}</h2>
      </div>
      <div className="shrink-0 space-y-2 border-b px-2 pt-2 pb-2">
        <ListHeader id="submissions-all" compact view={v} dims={spec.dims} search={{ placeholder: 'Search…', label: 'Search every form' }}
          leading={<PeriodPicker value={period.value} ranges={LIST_RANGES} anyTime compact onChange={period.set} />}
          sort={{ state: t, options: SORTS, defaultSort: due ? 'followUp' : 'received', defaultOrder: due ? 'asc' : 'desc' }} display={display}
          count={total !== undefined ? `${total.toLocaleString()} ${total === 1 ? 'submission' : 'submissions'}` : undefined} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {q.error ? <ErrorState className="m-3" error={q.error} onRetry={() => q.refetch()} />
          : q.isLoading ? <div className="space-y-1 p-2">{Array.from({ length: 8 }, (_, i) => <div key={i} className="flex-1 space-y-1.5 p-2"><Skeleton className="h-3.5 w-3/5" /><Skeleton className="h-3 w-2/5" /></div>)}</div>
          : rows.length === 0 ? (filtered && !(mine && !v.q && v.count === 1 && !period.active)
            ? <NoMatches query={v.q} filtered={v.count > (v.q ? 1 : 0) || period.active} onClear={() => { v.clearAll(); period.clear() }} />
            : <EmptyState icon={InboxIcon} title={mine ? 'Nothing is assigned to you' : 'No submissions yet'}>{mine ? 'Submissions someone assigns to you, in any form, appear here.' : 'New submissions from your website’s forms appear here.'}</EmptyState>)
          : (
            <ul role="list" className={cn('p-1.5', q.isPlaceholderData && 'opacity-60 transition-opacity')}>
              {rows.map((d, i) => {
                const f = byType.get(d._type)!
                return (
                  <Fragment key={d._id}>
                    {display.group && (i === 0 || groupKey(rows[i - 1]) !== groupKey(d)) && (
                      <GroupHeading>{display.group === 'form' ? f.title : display.group === 'assignee' ? (d._submission?.assignee ? memberName(d._submission.assignee) : 'Unassigned')
                        : <>{f.title}<StatusPill status={statusOf(d)} statuses={f.statuses} locale={p.defaultLocale} /></>}</GroupHeading>
                    )}
                    <SubmissionRow d={d} typeDef={types.get(d._type)!} statuses={f.statuses} display={display} to={href(d)} active={selected === d._id} formTitle={display.group === 'form' ? undefined : f.title} />
                  </Fragment>
                )
              })}
            </ul>
          )}
      </div>
      {!q.error && (total ?? 0) > 0 && (
        <Pagination className="shrink-0 border-t px-3 py-2" page={t.page} pageSize={t.pageSize} total={total} pageSizes={[25, 50, 100]} onPage={t.setPage} onPageSize={t.setPageSize} itemLabel="submissions" busy={q.isFetching} />
      )}
    </div>
  )
}

function SubmissionDetail({ typeDef, id, summary }: { typeDef: TypeDef; id: string; summary: FormSummary }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [sp] = useSearchParams()
  const q = useSubmission(p.papi, p.pid, p.ds, typeDef.name, id)
  const d = q.data
  const statuses = summary.statuses
  const canEdit = p.can('content:publish')
  if (q.isLoading) return <div className="space-y-4 p-6"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-8 w-80" /><Skeleton className="h-40 w-full" /></div>
  if (!d) return <EmptyState className="h-full" icon={InboxIcon} title="Submission not found">It may have been deleted (or removed by the retention policy).</EmptyState>
  const m = d._submission ?? {}
  const h = heading(typeDef, d)
  // Status, assignee and follow-up date (TES-486) go through the same PATCH; the list and the counts follow.
  // TES-787: one optimistic write for the three (lib/forms.ts); status and assignee offer Undo.
  const update = (patch: SubmissionPatch, failed: string, done?: string) => updateSubmissions(qc, p.papi, p.pid, p.ds, typeDef.name, [id], patch, { failed, done, unsetStatus: statuses[0]?.value })
  const setStatus = (value: string) => update({ status: value }, 'Could not change the status', `Marked as ${label(statuses.find((s) => s.value === value)?.title, p.defaultLocale, value)}`)
  const notesBase = `${p.papi.base}/forms/${p.ds}/${typeDef.name}/submissions/${encodeURIComponent(id)}/notes`
  const addNote = async (text: string) => {
    try { await api(notesBase, { body: { text } }); await qc.invalidateQueries({ queryKey: submissionsKey(p.pid, p.ds, typeDef.name) }) } catch (e) { toastError(e); throw e }
  }
  const deleteNote = async (key: string) => {
    if (!(await confirmDialog({ title: 'Delete this note?', destructive: true, confirmLabel: 'Delete', description: 'The note is removed for everyone.' }))) return
    try { await api(`${notesBase}/${encodeURIComponent(key)}`, { method: 'DELETE' }); await qc.invalidateQueries({ queryKey: submissionsKey(p.pid, p.ds, typeDef.name) }) } catch (e) { toastError(e) }
  }
  const remove = async () => {
    if (!(await confirmDialog({ title: 'Delete this submission permanently?', destructive: true, confirmLabel: 'Delete permanently', description: 'The submission, its history and its private attachments are erased. This cannot be undone.' }))) return
    try {
      await api(`${p.papi.base}/forms/${p.ds}/${typeDef.name}/submissions/delete`, { body: { ids: [id] } })
      toast.success('Submission deleted')
      await Promise.all([qc.invalidateQueries({ queryKey: submissionsKey(p.pid, p.ds, typeDef.name) }), qc.invalidateQueries({ queryKey: formsKey(p.pid, p.ds) })])
      navigate(p.to('submissions', typeDef.name) + (sp.toString() ? `?${sp}` : ''))
    } catch (e) { toastError(e) }
  }
  const fields = typeDef.fields.filter((f) => d[f.name] !== undefined && d[f.name] !== null && d[f.name] !== '')
  // 0.54: export only this submission (the export route's `ids`), named after it.
  const exportOne = async (format: 'csv' | 'json') => {
    try {
      const params = new URLSearchParams({ format, ids: id })
      const res = await fetch(`${p.papi.base}/forms/${p.ds}/${typeDef.name}/export?${params}`, { credentials: 'same-origin', headers: studioHeaders('', 'studio.submissions.export') })
      if (!res.ok) throw new Error(`Export failed (${res.status})`)
      saveBlob(await res.blob(), `${typeDef.name}-${id}.${format}`)
    } catch (e) { toastError(e) }
  }
  return (
    <div className="flex h-full min-w-0 flex-col">
      {/* TES-820: a container, so in a narrow detail pane the actions drop their labels and the name is not cut short. */}
      <header className="@container/submission flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5 sm:px-4">
        <BackButton to={p.to('submissions', typeDef.name)} label="Back to list" className="lg:hidden" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" title={h.title}>{h.title}</h2>
        {m.test && <span className="flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground" title="Sent with “Send a test submission”, not by a visitor"><FlaskConical className="size-3.5" />Test</span>}
        {/* The submission's actions sit next to its name: export it, open it in the editor; the menu keeps the destructive one. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="sm" aria-label="Export this submission" title="Export this submission"><Download /><span className="hidden @lg/submission:inline">Export</span></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel className="text-xs text-muted-foreground">This submission</DropdownMenuLabel>
            <DropdownMenuItem onSelect={() => exportOne('csv')}>CSV (Excel, Sheets)</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => exportOne('json')}>JSON</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="outline" size="sm" asChild><Link to={p.to('content', typeDef.name, id)} aria-label="Open in editor" title="Open in editor"><ExternalLink /><span className="hidden @lg/submission:inline">Open in editor</span></Link></Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem variant="destructive" disabled={!canEdit} onSelect={remove}><Trash2 />Delete permanently</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-6 px-4 pt-5 pb-16 sm:px-8">
          <div className="flex flex-wrap items-end gap-3">
            <StatusPicker value={m.status} statuses={statuses} locale={p.defaultLocale} onChange={setStatus} disabled={!canEdit} />
            <div className="space-y-1"><span className="block text-xs text-muted-foreground">Assignee</span><AssigneePicker value={m.assignee ?? null} onChange={(assignee) => update({ assignee }, assignee ? 'Could not assign' : 'Could not unassign', assignee ? 'Assigned' : 'Unassigned')} disabled={!canEdit} /></div>
            <div className="space-y-1"><span className="block text-xs text-muted-foreground">Follow up</span><FollowUpInput value={m.followUp ?? null} onChange={(followUp) => update({ followUp }, 'Could not set the follow-up date')} disabled={!canEdit} /></div>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border bg-muted/20 p-4 text-sm sm:gap-x-6">
            <Meta label="Received">{fullDate(m.receivedAt ?? d._createdAt)} <span className="text-muted-foreground">· <TimeAgo date={m.receivedAt ?? d._createdAt} /></span></Meta>
            {m.formTitle && <Meta label="Heading shown">{m.formTitle}</Meta>}
            {m.page && <Meta label="Page"><span className="break-all">{m.page}</span></Meta>}
            {d._sites && <Meta label="Site">{(d._sites as string[]).map((s) => p.sites.find((x) => x.id === s)?.name ?? s).join(', ')}</Meta>}
            {m.origin && <Meta label="Origin"><span className="break-all">{m.origin}</span></Meta>}
            <Meta label="Received via">{m.test ? 'Test submission' : m.via === 'token' ? 'Server (write-only token)' : m.via === 'api' ? 'API / Studio' : 'Website form'}</Meta>
            {m.ip && <Meta label="Visitor"><span className="font-mono text-xs" title="Keyed hash of the IP address; the address itself is never stored">#{m.ip.slice(0, 10)}</span></Meta>}
            {/* TES-700: what client details recorded (browser and system, country, the IP as kept, the screen). */}
            {clientRows(d._client as ClientDetails | undefined).map((r) => <Meta key={r.label} label={r.label}><span className={r.mono ? 'font-mono text-xs break-all' : undefined}>{r.value}</span></Meta>)}
          </dl>
          <section className="space-y-4">
            {fields.length === 0 && <p className="text-sm text-muted-foreground">No field values.</p>}
            {fields.map((f) => <FieldValue key={f.name} field={f} value={d[f.name]} />)}
          </section>
          {(m.consents?.length ?? 0) > 0 && (
            <section className="space-y-2"><h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Consent</h3>
              {m.consents!.map((c) => <p key={c.field} className="rounded-md border p-3 text-sm">“{c.text}” <span className="block pt-1 text-xs text-muted-foreground">Accepted {fullDate(c.acceptedAt)}</span></p>)}
            </section>
          )}
          <SubmissionNotes notes={m.notes ?? []} canEdit={canEdit} onAdd={addNote} onDelete={deleteNote} />
        </div>
      </div>
    </div>
  )
}

function Meta({ label: l, children }: { label: string; children: React.ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-muted-foreground">{l}</dt><dd className="mt-0.5">{children}</dd></div>
}

function FieldValue({ field, value }: { field: FieldDef; value: any }) {
  const title = field.title ?? field.name
  let body: React.ReactNode
  if (field.type === 'file' || field.type === 'image') body = <Attachment value={value} />
  else if (field.type === 'array' && Array.isArray(value) && value.some((v) => v?.asset)) body = <div className="space-y-2">{value.map((v, i) => <Attachment key={v._key ?? i} value={v} />)}</div>
  else if (field.type === 'array' && Array.isArray(value) && value.every((v) => typeof v === 'string')) body = value.join(', ') // a multi-select
  else if (field.type === 'array' && Array.isArray(value) && value.length > 0 && value.every((v) => typeof v?._ref === 'string')) body = <LinkedDocuments ids={value.map((v) => v._ref)} field={field} /> // TES-566
  else if (field.type === 'boolean') body = value ? 'Yes' : 'No'
  else if (field.type === 'email') body = <a className="text-primary underline-offset-4 hover:underline" href={`mailto:${value}`}>{value}</a>
  else if (field.type === 'url') body = <a className="break-all text-primary underline-offset-4 hover:underline" href={/^https?:\/\//.test(value) ? value : undefined} target="_blank" rel="noreferrer noopener">{value}</a>
  else if (field.type === 'reference' && typeof value?._ref === 'string') body = <LinkedDocuments ids={[value._ref]} field={field} /> // TES-566
  else if (typeof value === 'string' || typeof value === 'number') body = <span className="whitespace-pre-wrap break-words">{String(value)}</span>
  else body = <pre className="overflow-x-auto rounded-md bg-muted/40 p-2 text-xs">{JSON.stringify(value, null, 2)}</pre>
  return <div className="space-y-1"><h3 className="text-xs font-medium text-muted-foreground">{title}</h3><div className="text-sm">{body}</div></div>
}

/**
 * TES-566: the documents a submission names (a viewing request's listing), with their titles and a link to open them.
 * One query over the published and draft versions: a document deleted or unpublished since shows as such, with its id.
 */
function LinkedDocuments({ ids, field }: { ids: string[]; field: FieldDef }) {
  const p = useProject()
  const targets = new Set([...(field.to ?? []), ...(field.of ?? []).flatMap((m) => m.to ?? [])].map((t) => t.type))
  const types = p.schema.types.filter((t) => targets.has(t.name))
  const all = [...new Set(ids)].sort()
  const q = useQuery({
    queryKey: ['submission-refs', p.pid, p.ds, all.join(','), [...targets].join(',')], staleTime: 30_000, retry: false,
    queryFn: () => p.papi.query<{ _id: string; _type: string; title: unknown }[]>(p.ds, `*[_id in $ids]{_id, _type, "title": ${titleSelectExpr(types)}}`,
      { ids: [...all, ...all.map((id) => `drafts.${id}`)], lang: p.defaultLocale }, 'raw', 'studio.submissions.references'),
  })
  if (q.isError) return <ErrorState size="compact" title={`Could not load the linked documents (${ids.join(', ')})`} error={q.error} onRetry={() => q.refetch()} />
  const found = new Map((q.data ?? []).map((d) => [d._id, d]))
  return (
    <ul className="space-y-1.5">
      {ids.map((id, i) => {
        const pub = found.get(id)
        const draft = found.get(`drafts.${id}`)
        const doc = pub ?? draft
        const title = doc ? displayValue(doc.title, p.defaultLocale) || id : id
        return (
          <li key={`${id}-${i}`} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            {q.isLoading ? <Skeleton className="h-5 w-48" />
              : doc ? <Link className="min-w-0 truncate font-medium text-primary underline-offset-4 hover:underline" to={p.to('content', doc._type, id)}>{title}</Link>
                : <span className="text-muted-foreground">Deleted document</span>}
            {!q.isLoading && doc && !pub && <span className="rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground" title="The document was unpublished after the submission">Not published</span>}
            <code className="text-xs text-muted-foreground">{id}</code>
          </li>
        )
      })}
    </ul>
  )
}

/** A (private) attachment: name, size and a short-lived signed link. */
function Attachment({ value }: { value: any }) {
  const p = useProject()
  const ref: string | undefined = value?.asset?._ref
  // The asset document, cached under the same key as the editor's file fields (an answer for another submission's file never lands here).
  const q = useQuery({ queryKey: [...qk.assets(p.pid, p.ds), 'doc', ref], enabled: !!ref, staleTime: 60_000, retry: false,
    queryFn: () => p.papi.query<AssetDoc | null>(p.ds, '*[_id == $id][0]', { id: ref }) })
  const doc = q.isError ? null : q.data
  const href = useAssetHref(p.papi, p.ds, doc ?? undefined)
  if (!ref) return null
  if (doc === undefined) return <Skeleton className="h-12 w-full" />
  if (!doc) return <p className="text-sm text-destructive">Missing file <code className="text-xs">{ref}</code></p>
  const isImg = doc.mimeType?.startsWith('image/')
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card p-2.5">
      {isImg && href ? <img src={sized(href, 'w=96&h=96&fit=crop&auto=format')} alt="" className="size-12 rounded-md object-cover" /> : <span className="flex size-12 items-center justify-center rounded-md border bg-muted/50"><FileIcon className="size-5 text-muted-foreground" /></span>}
      <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{doc.originalFilename ?? doc._id}</p><p className="text-xs text-muted-foreground">{doc.mimeType} · {formatBytes(doc.size)}{doc.private && ' · private, link valid 5 min'}</p></div>
      {href ? <>
        <Button size="sm" variant="outline" asChild><a href={href} target="_blank" rel="noreferrer noopener">Open</a></Button>
        <Button size="icon-sm" variant="ghost" asChild aria-label="Download"><a href={`${href}${href.includes('?') ? '&' : '?'}dl=1`}><Download /></a></Button>
      </> : <Loader2 className="size-4 animate-spin text-muted-foreground" />}
    </div>
  )
}
