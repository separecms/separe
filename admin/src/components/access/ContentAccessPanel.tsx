// TES-484: "How to get this content". The editor's "How to get" tab (next to JSON) and the "How to get this list"
// sheet of document lists, database views and taxonomies. Everything is computed by lib/content-access.ts from the
// schema and the project's API address; the only fetches are the document's website URLs (routes, published) and the
// view's rows (already loaded by the database). Read-only.
import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Bot, Code2, ExternalLink, Globe, KeyRound, Lock, SquareTerminal } from 'lucide-react'
import { useProject, type ProjectCtxValue } from '@/lib/project'
import { routingApi } from '@/lib/routing'
import { isDocumentMode } from '@/fields/properties/model'
import { documentVisibility } from '@/lib/forms'
import { isSiteScoped } from '@/lib/sites'
import { safeHref } from '@/lib/urls'
import { contentAccess, type AccessInput, type AccessProject, type AccessTarget, type AccessType, type ContentAccess, type DocumentUrl, type Snippet } from '@/lib/content-access'
import type { SchemaLike } from '@/screens/query/builder'
import type { DocInfo, TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { CodeBlock, CopyButton } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { LocaleLabel } from '@/components/i18n/LocalePicker'

/** The built-in "How to get" tab's key in the editor's tab row (plugin views are `<plugin>.<name>`, so they cannot clash). */
export const ACCESS_VIEW = 'access'

/** The project part of the input: dataset, API address, schema, languages. */
export function accessProject(p: ProjectCtxValue): AccessProject {
  const apiUrl = p.api?.projectHost?.url ?? p.api?.url ?? `${window.location.origin}/p/${p.pid}/v1`
  const siteUrl = p.api?.url ?? `${window.location.origin}/p/${p.pid}/v1`
  const origin = siteUrl.replace(/\/p\/[^/]+\/v1\/?$/, '')
  const host = p.api?.projectHost
  return {
    pid: p.pid, dataset: p.ds, datasetPrivate: p.dataset?.visibility === 'private', apiUrl, apiHost: host ? host.sdk.apiHost : origin, useProjectHostname: !!host, origin,
    schema: p.schema as unknown as SchemaLike, locales: p.locales, defaultLocale: p.defaultLocale,
    readableTypes: p.schema.types.filter((t) => t.type === 'document' && p.canReadType(t.name)).map((t) => t.name),
  }
}

export function accessType(t: TypeDef): AccessType {
  return {
    name: t.name, title: t.title, visibility: t.visibility, perDocumentVisibility: t.perDocumentVisibility, i18n: t.i18n,
    siteScoped: isSiteScoped(t), page: isDocumentMode(t) || !!t.tree, taxonomy: !!t.taxonomy, fields: t.fields as AccessType['fields'],
  }
}

// ---------------------------------------------------------------- the panel

const ACCESS_ICON = { public: Globe, token: KeyRound, grant: Lock } as const
const ACCESS_TONE = {
  public: 'border-emerald-600/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200',
  token: 'border-sky-600/30 bg-sky-500/10 text-sky-900 dark:text-sky-200',
  grant: 'border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-200',
} as const

/** The whole answer: who can read it, the website address, the queries, the snippets and the notes. `controls`: version and language pickers. */
export function AccessPanel({ access, controls, className }: { access: ContentAccess; controls?: ReactNode; className?: string }) {
  const p = useProject()
  const Icon = ACCESS_ICON[access.access.kind]
  return (
    <div className={cn('space-y-6', className)} data-testid="content-access" data-access={access.access.kind} data-perspective={access.perspective}>
      <p className="text-sm text-muted-foreground" data-testid="access-summary">{access.summary}</p>
      {controls && <div className="flex flex-wrap items-center gap-2">{controls}</div>}

      <section aria-labelledby="access-who" className={cn('space-y-2 rounded-lg border p-3 sm:p-4', ACCESS_TONE[access.access.kind])} data-testid="access-who">
        <h3 id="access-who" className="flex items-center gap-2 text-sm font-semibold"><Icon className="size-4 shrink-0" aria-hidden />{access.access.title}</h3>
        <p className="text-sm">{access.access.explain}</p>
        {access.access.reasons.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-xs">{access.access.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
        {access.access.grant && (
          <p className="text-xs">The token's grant: <code className="rounded bg-background/70 px-1 py-0.5 font-mono" data-testid="access-grant">{access.access.grant}</code></p>
        )}
        {access.access.kind !== 'public' && p.can('admin') && (
          <Button variant="outline" size="xs" asChild className="bg-background/70"><Link to={p.to('settings', 'api', 'tokens')}><KeyRound />Manage read tokens</Link></Button>
        )}
      </section>

      {access.urls.length > 0 && (
        <section aria-labelledby="access-urls" className="space-y-2" data-testid="access-urls">
          <h3 id="access-urls" className="text-sm font-semibold">On your website</h3>
          <p className="text-xs text-muted-foreground">The published address of this document{access.urls.length > 1 ? ', in every language' : ''}.</p>
          <ul className="divide-y rounded-lg border">
            {access.urls.map((u) => (
              <li key={u.lang} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-sm">
                <span className="w-8 shrink-0 font-mono text-xs text-muted-foreground uppercase">{u.lang}</span>
                <code className="min-w-0 flex-1 basis-40 font-mono text-xs break-all">{u.path}</code>
                <span className="flex shrink-0 gap-1">
                  <CopyButton text={u.url} size="icon-sm" variant="ghost" label={`Copy the ${u.lang} address`} />
                  {safeHref(u.url) && <Button variant="ghost" size="icon-sm" asChild aria-label={`Open the ${u.lang} page`}><a href={safeHref(u.url)} target="_blank" rel="noreferrer"><ExternalLink /></a></Button>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="access-queries" className="space-y-4">
        <div className="space-y-1">
          <h3 id="access-queries" className="text-sm font-semibold">The query</h3>
          <p className="text-xs text-muted-foreground">Separe answers GROQ queries. Run one in the Query tool, or call its URL.</p>
        </div>
        {access.queries.map((q) => (
          <div key={q.id} className="space-y-2" data-testid={`access-query-${q.id}`}>
            <div>
              <h4 className="text-sm font-medium">{q.label}</h4>
              <p className="text-xs text-muted-foreground">{q.description}</p>
            </div>
            <CodeBlock code={q.query} lang="groq" label={Object.keys(q.params).length ? `GROQ · ${Object.entries(q.params).map(([k, v]) => `$${k} = ${JSON.stringify(v)}`).join(', ')}` : 'GROQ'} copyLabel="Copy query" />
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="xs" asChild><Link to={`${p.to('query')}${q.playground}`} data-testid={`access-open-query-${q.id}`}><SquareTerminal />Open in Query</Link></Button>
              <CopyButton text={q.url} size="xs" label="Copy URL" />
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{q.perspective}</span>
            </div>
          </div>
        ))}
      </section>

      <section aria-labelledby="access-code" className="space-y-3">
        <h3 id="access-code" className="text-sm font-semibold">Copy-ready code</h3>
        <Tabs defaultValue="next">
          <div className="overflow-x-auto border-b">
            <TabsList variant="line" className="border-b-0" aria-label="Code for">
              <TabsTrigger value="next" data-testid="access-tab-next"><Code2 />Next.js</TabsTrigger>
              <TabsTrigger value="js" data-testid="access-tab-js"><Code2 />JavaScript</TabsTrigger>
              <TabsTrigger value="http" data-testid="access-tab-http"><Globe />HTTP</TabsTrigger>
              <TabsTrigger value="mcp" data-testid="access-tab-mcp"><Bot />Agents (MCP)</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="next" className="space-y-4 pt-3"><Snippets list={access.snippets.next} intro={<>The <code className="font-mono">separe</code> package's Next.js helpers: <code className="font-mono">defineLive</code> once, then <code className="font-mono">separeFetch</code> or <code className="font-mono">resolveRoute</code> in your pages.</>} /></TabsContent>
          <TabsContent value="js" className="space-y-4 pt-3"><Snippets list={access.snippets.js} intro="Any JavaScript or TypeScript app, server or script, with the separe client." /></TabsContent>
          <TabsContent value="http" className="space-y-4 pt-3"><Snippets list={access.snippets.http} intro="Any language: one HTTP request. The answer is JSON with the result in result." /></TabsContent>
          <TabsContent value="mcp" className="space-y-4 pt-3">
            <Snippets list={access.snippets.mcp} intro={<>An AI agent connected over MCP calls these tools. Agents always use their own token, and read private types only when granted. <Link className="underline underline-offset-2" to={p.to('settings', 'api', 'connections')}>Connect an agent</Link></>} />
          </TabsContent>
        </Tabs>
      </section>

      {access.notes.length > 0 && (
        <section aria-label="Good to know" className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground" data-testid="access-notes">
          {access.notes.map((n) => <p key={n} className="flex gap-2"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{n}</p>)}
        </section>
      )}
      <p className="text-xs text-muted-foreground">
        More in Help: <Link className="underline underline-offset-2" to={p.to('help', 'guides', 'querying')}>Querying</Link>, <Link className="underline underline-offset-2" to={p.to('help', 'guides', 'frontend-integration')}>Frontend integration</Link> and <Link className="underline underline-offset-2" to={p.to('help', 'guides', 'access-control')}>Access control</Link>.
      </p>
    </div>
  )
}

function Snippets({ list, intro }: { list: Snippet[]; intro: ReactNode }) {
  return (
    <>
      <p className="text-xs text-muted-foreground">{intro}</p>
      {list.map((s) => (
        <div key={s.id} className="space-y-1.5" data-testid={`access-snippet-${s.id}`}>
          <CodeBlock code={s.code} lang={s.lang} label={s.label} />
          {s.note && <p className="text-xs text-muted-foreground">{s.note}</p>}
        </div>
      ))}
    </>
  )
}

function LanguagePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const p = useProject()
  if (p.locales.length < 2) return null
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-auto min-w-32" aria-label="Language" data-testid="access-lang"><SelectValue /></SelectTrigger>
      <SelectContent>{p.locales.map((l) => <SelectItem key={l.id} value={l.id}><LocaleLabel locale={l} /></SelectItem>)}</SelectContent>
    </Select>
  )
}

// ---------------------------------------------------------------- the editor's tab

type Version = { kind: 'draft' } | { kind: 'published' } | { kind: 'release'; id: string; title: string }
const versionKey = (v: Version) => (v.kind === 'release' ? `release:${v.id}` : v.kind)

/** The editor's "How to get" tab: the document's version, language, URLs and everything to read it. */
export function DocumentAccessView({ id, typeDef, info, release, releases }: {
  id: string; typeDef: TypeDef; info: DocInfo; release: string | null
  releases: { release: { id: string; title?: string; state: string } }[]
}) {
  const p = useProject()
  const versions = useMemo<Version[]>(() => [
    { kind: 'published' } as const,
    ...(info.draft ? [{ kind: 'draft' } as const] : []),
    ...releases.filter((r) => r.release.state === 'active' || r.release.state === 'scheduled' || r.release.id === release)
      .map((r) => ({ kind: 'release', id: r.release.id, title: r.release.title || r.release.id }) as const),
  ], [info.draft, releases, release])
  const [picked, setPicked] = useState(release ? `release:${release}` : info.published || !info.draft ? 'published' : 'draft')
  const version = versions.find((v) => versionKey(v) === picked) ?? versions[0]
  const doc = info.draft ?? info.published
  const docLang = typeDef.i18n === 'document' && typeof doc?._lang === 'string' ? doc._lang : undefined
  const [lang, setLang] = useState(docLang ?? p.defaultLocale)
  const priv = documentVisibility(typeDef, doc as { _visibility?: unknown } | null) === 'private'
  // The published URLs (routes index); nothing for private documents and types without a URL pattern.
  const urlsQ = useQuery({
    queryKey: ['doc-urls', p.pid, p.ds, id, info.published?._rev ?? ''], enabled: !!info.published && !priv, staleTime: 10_000, retry: false,
    queryFn: () => routingApi(p.papi).docUrls(p.ds, id),
  })
  const urls: DocumentUrl[] = Object.entries(urlsQ.data?.urls ?? {}).filter(([, u]) => !u.fallback).map(([l, u]) => ({ lang: l, url: u.url, path: u.path }))
  const slug = (doc?.slug as { current?: unknown } | undefined)?.current
  const target: AccessTarget = {
    kind: 'document', id, private: priv, lang: docLang, urls, slug: typeof slug === 'string' ? slug : undefined,
    version: version.kind === 'release' ? { release: version.id, title: version.title } : version.kind,
  }
  const access = useMemo(() => contentAccess({ project: accessProject(p), type: accessType(typeDef), target, lang, site: p.site } satisfies AccessInput),
    [p, typeDef, JSON.stringify(target), lang]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="mx-auto w-full max-w-4xl space-y-4 px-4 pt-6 pb-24 sm:px-8" data-testid="access-view">
      <h2 className="flex items-center gap-2 text-base font-semibold"><Code2 className="size-4" aria-hidden />How to get this content</h2>
      <AccessPanel access={access} controls={<>
        <Select value={versionKey(version)} onValueChange={setPicked}>
          <SelectTrigger size="sm" className="w-auto min-w-36" aria-label="Version" data-testid="access-version"><SelectValue /></SelectTrigger>
          <SelectContent>
            {versions.map((v) => <SelectItem key={versionKey(v)} value={versionKey(v)}>{v.kind === 'draft' ? 'Draft' : v.kind === 'published' ? `Published${info.published ? '' : ' (not yet)'}` : `Release: ${v.title}`}</SelectItem>)}
          </SelectContent>
        </Select>
        {!docLang && <LanguagePicker value={lang} onChange={setLang} />}
      </>} />
    </div>
  )
}

// ---------------------------------------------------------------- lists, views and taxonomies (a sheet)

export type ListAccessTarget = Exclude<AccessTarget, { kind: 'document' }>

/** "How to get this list": a side sheet (full width on phones) with the panel for a list, a view or a taxonomy. */
export function ListAccessSheet({ open, onOpenChange, typeDef, target }: { open: boolean; onOpenChange: (open: boolean) => void; typeDef: TypeDef; target: ListAccessTarget }) {
  const p = useProject()
  const [lang, setLang] = useState(p.defaultLocale)
  const access = useMemo(() => (open ? contentAccess({ project: accessProject(p), type: accessType(typeDef), target, lang, site: p.site }) : null),
    [open, p, typeDef, JSON.stringify(target), lang]) // eslint-disable-line react-hooks/exhaustive-deps
  const what = target.kind === 'view' ? `the view “${target.name}”` : target.kind === 'taxonomy' ? 'these terms' : 'this list'
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-2xl" data-testid="access-sheet">
        <SheetHeader className="border-b">
          <SheetTitle className="flex items-center gap-2"><Code2 className="size-4" aria-hidden />How to get {what}</SheetTitle>
          <SheetDescription>How a website or an agent reads {typeDef.title ?? typeDef.name} from Separe.</SheetDescription>
        </SheetHeader>
        {access && <AccessPanel className="p-4" access={access} controls={<LanguagePicker value={lang} onChange={setLang} />} />}
      </SheetContent>
    </Sheet>
  )
}
