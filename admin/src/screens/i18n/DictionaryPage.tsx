// TES-247: Content → Dictionary. UI strings of the website (menu labels, buttons, "{count} items") per language, with
// plural forms per language (CLDR categories from Intl.PluralRules), placeholder checks and the TypeScript key union.
// Websites read it with getDictionary(locale) / t() from separe/next.
// WS-I 0.15: keys a website registered in development (createMissingKeyReporter) or `separe deploy` (i18n.extract) found in the
// code are marked "new" until an editor reviews them: the "New" filter with its count, a badge per key, "Mark reviewed".
// 0.55: a key opens on a page of its own (translations/dictionary/<key>, a new one at …/~new) instead of a side sheet,
// like the other detail pages: the address can be shared, and the back link keeps the list's search and filter (both
// live in the list's query string: ?q=…&filter=new).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, BookA, Braces, CheckCheck, Loader2, Plus, SearchX, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ago } from '@/lib/time'
import {
  KEY_RE, dictionaryApi, dictionaryKeys, isPlural, placeholders, pluralCategories,
  type DictionaryEntry, type DictionaryView, type Message, type PluralForms,
} from '@/lib/dictionary'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DataTable, type Column } from '@/components/app/data-table'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CodeBlock, EmptyState, NoMatches, ErrorState, Page, PageHeader } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { BackLink, DetailMissing, DetailSkeleton } from '@/components/app/detail-page'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { SearchField } from '@/components/app/SearchField'
import { ToneBadge } from '@/components/app/ToneBadge'

type Filter = 'all' | 'new' | 'missing' | 'issues'
const FILTERS: Filter[] = ['all', 'new', 'missing', 'issues']
/** The path segment of the page that adds a key (no key can be named so: KEY_RE has no "~"). */
export const NEW_KEY = '~new'
const SOURCE_LABEL: Record<string, string> = { auto: 'Registered by your website', extract: 'Found in your website’s code' }
type Lang = DictionaryView['languages'][number]

const preview = (m: Message | undefined) => (m === undefined ? '' : isPlural(m) ? m.other ?? Object.values(m)[0] ?? '' : m)

export function DictionaryPage() {
  const p = useProject()
  const api = dictionaryApi(p.papi)
  const q = useQuery({ queryKey: dictionaryKeys.all(p.pid), queryFn: api.list })
  // The search and the filter are mirrored in the address (?q=…&filter=new), so a key's page can come back to the same list.
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState(() => params.get('q') ?? '')
  const [filter, setFilter] = useState<Filter>(() => (FILTERS.includes(params.get('filter') as Filter) ? (params.get('filter') as Filter) : 'all'))
  const listSearch = useMemo(() => { const n = new URLSearchParams(); if (search) n.set('q', search); if (filter !== 'all') n.set('filter', filter); const t = n.toString(); return t ? `?${t}` : '' }, [search, filter])
  useEffect(() => { if (`?${params.toString()}`.replace(/^\?$/, '') !== listSearch) setParams(new URLSearchParams(listSearch), { replace: true }) }, [listSearch]) // eslint-disable-line react-hooks/exhaustive-deps
  const keyHref = (key: string) => `${p.to('translations', 'dictionary', key)}${listSearch}`
  const [typesOpen, setTypesOpen] = useState(false)
  const canEdit = p.can('content:publish')
  const langs = q.data?.languages ?? []
  const qc = useQueryClient()
  const [reviewing, setReviewing] = useState(false)

  const issuesByKey = useMemo(() => {
    const m = new Map<string, DictionaryView['issues']>()
    for (const i of q.data?.issues ?? []) { if (!m.has(i.key)) m.set(i.key, []); m.get(i.key)!.push(i) }
    return m
  }, [q.data])
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase()
    return (q.data?.entries ?? []).filter((e) => {
      if (s && !`${e.key} ${e.description} ${Object.values(e.messages).map(preview).join(' ')}`.toLowerCase().includes(s)) return false
      const iss = issuesByKey.get(e.key) ?? []
      if (filter === 'new') return e.status === 'new'
      if (filter === 'missing') return iss.some((i) => i.code === 'missing_translation')
      if (filter === 'issues') return iss.some((i) => i.code !== 'missing_translation')
      return true
    })
  }, [q.data, search, filter, issuesByKey])
  const missingCount = (q.data?.entries ?? []).filter((e) => (issuesByKey.get(e.key) ?? []).some((i) => i.code === 'missing_translation')).length
  const issueCount = (q.data?.entries ?? []).filter((e) => (issuesByKey.get(e.key) ?? []).some((i) => i.code !== 'missing_translation')).length
  const newKeys = (q.data?.entries ?? []).filter((e) => e.status === 'new').map((e) => e.key)
  const markAllReviewed = async () => {
    if (!(await confirmDialog({ title: `Mark ${newKeys.length} new ${newKeys.length === 1 ? 'string' : 'strings'} reviewed?`, description: 'They leave the “New” list. Their texts do not change; missing translations still show under “Missing”.', confirmLabel: 'Mark reviewed' }))) return
    setReviewing(true)
    try {
      for (let i = 0; i < newKeys.length; i += 1000) await dictionaryApi(p.papi).set(Object.fromEntries(newKeys.slice(i, i + 1000).map((k) => [k, { status: 'reviewed' as const }])))
      toast.success('Marked reviewed')
      qc.invalidateQueries({ queryKey: dictionaryKeys.all(p.pid) })
    } catch (e) { toastError(e) } finally { setReviewing(false) }
  }

  return (
    <Page data-testid="dictionary-page">{/* WS-D 0.12: the page scrolls (it had no scroll container, so long lists were cut off) */}
      <PageHeader title="Dictionary"
        description={<>UI strings of your website, per language: menu labels, buttons, “{'{count}'} items”. The site reads them with <code className="text-xs">getDictionary(locale)</code> from <code className="text-xs">separe/next</code>.</>}
        actions={<>
          {canEdit && filter === 'new' && newKeys.length > 0 && <Button variant="outline" onClick={markAllReviewed} disabled={reviewing}>{reviewing ? <Loader2 className="animate-spin" /> : <CheckCheck />}Mark all reviewed</Button>}
          <Button variant="outline" onClick={() => setTypesOpen(true)} disabled={!q.data?.entries.length}><Braces />TypeScript</Button>
          {canEdit && <Button asChild><Link to={keyHref(NEW_KEY)}><Plus />Add key</Link></Button>}
        </>} />
      <div className="flex flex-wrap items-center gap-3">
        <SearchField className="min-w-0 flex-1 basis-60" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search keys and texts" aria-label="Search the dictionary" />
        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)} className="max-w-full min-w-0">
          <TabsList className="max-w-full justify-start overflow-x-auto">
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="new" data-testid="dictionary-filter-new">New{newKeys.length > 0 && <Badge className="ml-1 h-4 px-1 text-[10px]" aria-label={`${newKeys.length} new`}>{newKeys.length}</Badge>}</TabsTrigger>
            <TabsTrigger value="missing">Missing{missingCount > 0 && <Badge variant="secondary" className="ml-1 h-4 px-1 text-[10px]">{missingCount}</Badge>}</TabsTrigger>
            <TabsTrigger value="issues">Placeholders{issueCount > 0 && <Badge variant="secondary" className="ml-1 h-4 px-1 text-[10px]">{issueCount}</Badge>}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 rounded-lg" />)}</div>
        : !q.data!.entries.length ? (
          <EmptyState icon={BookA} title="No UI strings yet" variant="card"
            action={canEdit && <Button asChild><Link to={keyHref(NEW_KEY)}><Plus />Add the first key</Link></Button>}>
            Keys like <code className="text-xs">nav.contact</code> hold a text per language. Agents can fill them with the <code className="text-xs">set_dictionary_entries</code> tool.
          </EmptyState>
        ) : !rows.length && filter === 'new' && !search.trim() ? (
          <EmptyState icon={Sparkles} title="No new strings" variant="card">
            Strings your website registers in development, or that <code className="text-xs">separe deploy</code> finds in its code, wait here until someone reviews them.
          </EmptyState>
        ) : !rows.length ? <NoMatches variant="card" query={search} filtered={filter !== 'all'} onClear={() => { setSearch(''); setFilter('all') }} />
        : (
          // TES-468: one table at every width. From a wide table up each language has a column; narrower, the texts
          // are listed under the key.
          <DataTable label="Dictionary" rows={rows} rowKey={(e) => e.key} rowHref={(e) => keyHref(e.key)} rowLabel={(e) => e.key} maxHeight={null} hidePager
            columns={[
              { id: 'key', header: 'Key', className: 'align-top @2xl:w-[28%]', cell: (e) => <>
                <span className="flex flex-wrap items-center gap-1.5"><span className="font-mono text-sm font-medium [overflow-wrap:anywhere]">{e.key}</span><NewBadge entry={e} /></span>
                {e.description && <div className="line-clamp-1 text-xs text-muted-foreground">{e.description}</div>}
                <dl className="mt-2 space-y-1 @2xl:hidden">{langs.map((l) => (
                  <div key={l.id} className="flex min-w-0 gap-2 text-sm"><dt className="w-7 shrink-0 font-mono text-xs leading-5 text-muted-foreground uppercase">{l.id}</dt><dd className="min-w-0 flex-1"><Cell m={e.messages[l.id]} /></dd></div>
                ))}</dl>
                <IssueHint issues={issuesByKey.get(e.key)} />
              </> },
              ...langs.map((l) => ({ id: `lang:${l.id}`, showFrom: '2xl', className: 'max-w-56 align-top',
                header: <><span className="font-mono uppercase">{l.id}</span>{l.id === q.data!.defaultLanguage && <span className="ml-1 font-normal">default</span>}</>,
                cell: (e: DictionaryEntry) => <Cell m={e.messages[l.id]} /> } satisfies Column<DictionaryEntry>)),
            ] satisfies Column<DictionaryEntry>[]} />
        )}

      <TypesDialog open={typesOpen} onOpenChange={setTypesOpen} />
    </Page>
  )
}

function NewBadge({ entry }: { entry: DictionaryEntry }) {
  if (entry.status !== 'new') return null
  return <ToneBadge tone="info" className="h-4 shrink-0 px-1 text-[10px] font-normal" title={SOURCE_LABEL[entry.source ?? ''] ?? 'New'}>new</ToneBadge>
}

function Cell({ m }: { m: Message | undefined }) {
  if (m === undefined || m === '') return <span className="text-xs text-muted-foreground italic">Missing</span>
  return (
    <span className="flex min-w-0 items-start gap-1.5">
      <span className="line-clamp-2 text-sm break-words">{preview(m)}</span>
      {isPlural(m) && <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px] font-normal">plural</Badge>}
    </span>
  )
}

function IssueHint({ issues }: { issues?: DictionaryView['issues'] }) {
  const mismatch = (issues ?? []).filter((i) => i.code !== 'missing_translation')
  if (!mismatch.length) return null
  return <div className="mt-1 flex items-start gap-1 text-xs text-amber-600 dark:text-amber-400"><AlertTriangle className="mt-px size-3 shrink-0" /><span className="line-clamp-2">{mismatch[0].message}</span></div>
}

function TypesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const p = useProject()
  const q = useQuery({ queryKey: [...dictionaryKeys.all(p.pid), 'types'], queryFn: dictionaryApi(p.papi).types, enabled: open })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Dictionary keys as TypeScript</DialogTitle>
          <DialogDescription>Pass <code className="text-xs">DictionaryKey</code> to <code className="text-xs">getDictionary&lt;DictionaryKey&gt;(lang)</code> so <code className="text-xs">t()</code> only accepts existing keys.</DialogDescription>
        </DialogHeader>
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-40" /> : <CodeBlock code={q.data ?? ''} label="separe.dictionary.ts" lang="ts" className="max-h-[60vh] overflow-auto" />}
      </DialogContent>
    </Dialog>
  )
}

// ---------------------------------------------------------------- a key's page

/** translations/dictionary/<key> (or …/~new): one key with its text in every language. */
export function DictionaryKeyPage({ name }: { name: string }) {
  const p = useProject()
  const navigate = useNavigate()
  const { search } = useLocation()
  const q = useQuery({ queryKey: dictionaryKeys.all(p.pid), queryFn: dictionaryApi(p.papi).list })
  const listHref = `${p.to('translations', 'dictionary')}${search}`
  const back = <BackLink to={listHref} testId="dictionary-back">Dictionary</BackLink>
  const isNew = name === NEW_KEY
  const canEdit = p.can('content:publish')
  const entry = isNew ? 'new' as const : q.data?.entries.find((e) => e.key === name)
  let body
  if (q.error) body = <DetailMissing back={back} testId="dictionary-key-page" missing={false} icon={SearchX} title="" backTo={listHref} backLabel="Back to the dictionary" heading="Dictionary key" error={q.error} onRetry={() => q.refetch()}>{null}</DetailMissing>
  else if (!q.data) body = <DetailSkeleton back={back} label="Loading the key" testId="dictionary-key-page" />
  else if (!entry || (isNew && !canEdit)) body = (
    <DetailMissing back={back} testId="dictionary-key-page" missing icon={SearchX} title={isNew ? 'You cannot add keys' : 'Key not found'} backTo={listHref} backLabel="Back to the dictionary" heading="Dictionary key">
      {isNew ? 'Adding and changing UI strings needs a role that can publish.' : <>The dictionary has no key <code className="font-mono text-xs">{name}</code>. It may have been deleted or renamed.</>}
    </DetailMissing>
  )
  else body = <KeyForm key={isNew ? NEW_KEY : name} entry={entry} langs={q.data.languages} defaultLanguage={q.data.defaultLanguage ?? p.defaultLocale} back={back}
    existing={new Set(q.data.entries.map((e) => e.key))} readOnly={!canEdit} onClose={() => navigate(listHref)} />
  return <Page className="max-w-3xl" data-testid="dictionary-key">{body}</Page>
}

function KeyForm({ entry, langs, defaultLanguage, existing, readOnly, back, onClose }: {
  entry: DictionaryEntry | 'new'; langs: Lang[]; defaultLanguage: string; existing: Set<string>; readOnly: boolean; back: ReactNode; onClose: () => void
}) {
  const p = useProject()
  const qc = useQueryClient()
  const isNew = entry === 'new'
  const base = entry && entry !== 'new' ? entry : null
  const [key, setKey] = useState(base?.key ?? '')
  const [description, setDescription] = useState(base?.description ?? '')
  const [messages, setMessages] = useState<Record<string, Message>>(() => ({ ...(base?.messages ?? {}) }))
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)
  const isNewString = base?.status === 'new'
  const [markReviewed, setMarkReviewed] = useState(true)
  const keyErr = isNew ? (!key ? '' : !KEY_RE.test(key) ? 'Letters, digits and _, grouped with “.” or “-”, e.g. nav.contact' : existing.has(key) ? 'This key exists already' : '') : ''
  const plural = Object.values(messages).some(isPlural)
  const want = placeholders(messages[defaultLanguage])

  const setPlural = (on: boolean) => setMessages((ms) => Object.fromEntries(Object.entries(ms).map(([l, m]) => [l, on ? (isPlural(m) ? m : { other: m }) : (isPlural(m) ? m.other ?? '' : m)])))
  const setMsg = (lang: string, m: Message) => setMessages((ms) => ({ ...ms, [lang]: m }))
  const save = async () => {
    setBusy('save')
    try {
      const out: Record<string, Message | null> = {}
      for (const l of langs) {
        const m = messages[l.id]
        if (isPlural(m)) {
          const forms = Object.fromEntries(Object.entries(m).filter(([, v]) => typeof v === 'string' && v !== '')) as PluralForms
          out[l.id] = Object.keys(forms).length ? forms : null // without "other" the server explains what is missing
        } else out[l.id] = m ? m : null // empty removes the language
      }
      const r = await dictionaryApi(p.papi).set({ [key]: { messages: out, description, ...(isNewString && markReviewed ? { status: 'reviewed' as const } : {}) } })
      const mismatch = r.issues.filter((i) => i.code === 'placeholder_mismatch')
      if (mismatch.length) toast.warning('Saved with placeholder differences', { description: mismatch[0].message })
      else toast.success(`${key} saved`)
      qc.invalidateQueries({ queryKey: dictionaryKeys.all(p.pid) })
      onClose()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const remove = async () => {
    if (!(await confirmDialog({ title: `Delete ${key}?`, description: 'Every language of this key is removed. Pages that still use it show the key itself.', confirmLabel: 'Delete key', destructive: true }))) return
    setBusy('delete')
    try { await dictionaryApi(p.papi).remove(key); toast.success(`${key} deleted`); qc.invalidateQueries({ queryKey: dictionaryKeys.all(p.pid) }); onClose() }
    catch (e) { toastError(e) } finally { setBusy(null) }
  }

  return (
    <div className="space-y-6" data-testid="dictionary-key-page" data-state="ready" data-key={isNew ? '' : key}>
      <header className="space-y-4">
        {back}
        <div className="min-w-0 space-y-1">
          <h1 className={cn('text-xl font-semibold tracking-tight [overflow-wrap:anywhere]', !isNew && 'font-mono')}>{isNew ? 'New key' : key}</h1>
          <p className="text-sm text-muted-foreground">{isNew ? 'A key and its text in every language.' : base ? `Updated ${ago(base.updatedAt)}` : ''}{readOnly ? ' · Read-only: changing UI strings needs a role that can publish.' : ''}</p>
        </div>
      </header>
    <form id="dict-entry" className="space-y-5 rounded-xl border bg-card p-4 sm:p-5" onSubmit={(e) => { e.preventDefault(); if (!keyErr && key && !readOnly) save() }}>
      <fieldset disabled={readOnly} className="space-y-5">
        {isNewString && (
          <Alert className="border-sky-500/30 bg-sky-500/5">
            <Sparkles className="text-sky-600" />
            <AlertTitle>New string</AlertTitle>
            <AlertDescription>
              <p>{SOURCE_LABEL[base?.source ?? ''] ?? 'Registered automatically'}{base?.createdAt ? ` ${ago(base.createdAt)}` : ''}. Check the default text, add the translations, then mark it reviewed.</p>
              {!readOnly && <label className="mt-2 flex items-center gap-2 text-foreground"><Checkbox checked={markReviewed} onCheckedChange={(v) => setMarkReviewed(v === true)} aria-label="Mark reviewed when saving" />Mark reviewed when saving</label>}
            </AlertDescription>
          </Alert>
        )}
        {isNew && (
          <div className="space-y-1.5">
            <Label htmlFor="dict-key">Key</Label>
            <Input id="dict-key" autoFocus value={key} onChange={(e) => setKey(e.target.value.trim())} placeholder="nav.contact" className="font-mono" aria-invalid={!!keyErr || undefined} />
            {keyErr && <p className="text-xs text-destructive">{keyErr}</p>}
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="dict-desc">Description</Label>
          <Input id="dict-desc" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Where the text appears (helps translators and agents)" />
        </div>
        <label className="flex items-center justify-between gap-4 rounded-lg border px-3 py-2">
          <span><span className="block text-sm">Plural forms</span><span className="block text-xs text-muted-foreground">Pick the text by {'{count}'}: one, few, many, other… per language</span></span>
          <Switch checked={plural} onCheckedChange={setPlural} aria-label="Plural forms" />
        </label>
        {want.length > 0 && <p className="text-xs text-muted-foreground">Placeholders: {want.map((x) => <code key={x} className="mr-1 rounded bg-muted px-1 font-mono">{`{${x}}`}</code>)}</p>}
        <div className="space-y-4">
          {langs.map((l) => {
            const m = messages[l.id]
            const got = placeholders(m)
            const off = m !== undefined && m !== '' && got.join() !== want.join()
            return (
              <div key={l.id} className="space-y-1.5">
                <Label htmlFor={`dict-${l.id}`} className="flex items-center gap-2"><span className="font-mono text-xs uppercase">{l.id}</span><span className="font-normal text-muted-foreground">{l.nativeName}</span>{l.id === defaultLanguage && <Badge variant="secondary" className="h-4 px-1 text-[10px]">default</Badge>}</Label>
                {plural ? (
                  <div className="space-y-1.5 rounded-lg border p-2">
                    {pluralCategories(l.tag).map((c) => (
                      <div key={c} className="flex items-center gap-2">
                        <span className="w-12 shrink-0 text-xs text-muted-foreground">{c}</span>
                        <Input id={c === 'other' ? `dict-${l.id}` : undefined} aria-label={`${l.id} ${c}`} value={(isPlural(m) ? m[c as keyof PluralForms] : '') ?? ''}
                          onChange={(e) => setMsg(l.id, { ...(isPlural(m) ? m : {}), [c]: e.target.value })} placeholder={c === 'other' ? 'required' : ''} />
                      </div>
                    ))}
                  </div>
                ) : (
                  <Textarea id={`dict-${l.id}`} rows={1} className="min-h-9" value={typeof m === 'string' ? m : ''} onChange={(e) => setMsg(l.id, e.target.value)} placeholder={l.id === defaultLanguage ? 'Text' : `Text in ${l.nativeName}`} />
                )}
                {off && <p className={cn('flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400')}><AlertTriangle className="size-3" />Uses {got.length ? got.map((x) => `{${x}}`).join(', ') : 'no placeholders'}; the default language uses {want.length ? want.map((x) => `{${x}}`).join(', ') : 'none'}</p>}
              </div>
            )
          })}
        </div>
      </fieldset>
    </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!isNew && !readOnly ? <Button variant="ghost" className="text-destructive hover:text-destructive" onClick={remove} disabled={!!busy}>{busy === 'delete' ? <Loader2 className="animate-spin" /> : <Trash2 />}Delete key</Button> : <span />}
        <div className="flex gap-2">
          <Button variant="outline" onClick={onClose}>{readOnly ? 'Back' : 'Cancel'}</Button>
          {!readOnly && <Button type="submit" form="dict-entry" disabled={!!busy || !key || !!keyErr}>{busy === 'save' ? <Loader2 className="animate-spin" /> : null}Save</Button>}
        </div>
      </div>
    </div>
  )
}
