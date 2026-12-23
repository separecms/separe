// TES-960: another website for a project that has one or more: its name and id (and those of today's website, when the
// project had no list of websites yet), then what changes, from the dry run of the same request that adds it. Nothing
// is saved before the last button. That one request gives the existing documents to today's website first and saves the
// websites last, so the website that is live loses nothing meanwhile (PUT …/sites, src/content/site-assign.ts).
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowLeft, Globe, Loader2, Plus } from 'lucide-react'
import { useProject } from '@/lib/project'
import { draftPreviewUrl, isLocalOrigin, originOf, suggestWebsite, websiteOrigin, websiteProblems } from '@/lib/connect-website'
import { plural } from '@/lib/format'
import { i18nApi, isPerSite, isSiteScoped, type SitesChange } from '@/lib/sites'
import type { ProjectSettings, Site } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { FormError, useBusy } from '@/components/project-setup/parts'
import { websiteType } from '@/components/i18n/EditorControls'
import { DocumentWebsites, assignmentOf, type DocumentChoice } from './WebsiteDocuments'

/** `origin`: the new website's address as connected; its draft preview opens there also when its public address differs. */
export function AddWebsite({ origin, settings, onBack, onBusy, onAdded }: {
  origin: string; settings: ProjectSettings; onBack: () => void
  /** The request that adds the website runs: the dialog stays open. */ onBusy: (busy: boolean) => void
  onAdded: (site: Site) => Promise<void>
}) {
  const p = useProject()
  const have = settings.sites ?? []
  const [today, setToday] = useState<Site | null>(() => {
    if (have.length) return null
    const url = originOf(settings.preview?.url) ?? ''
    return { id: 'main', name: p.project.name, url, ...(settings.preview?.url ? { previewUrl: settings.preview.url } : {}) }
  })
  const [added, setAdded] = useState<Site>(() => ({ ...suggestWebsite(origin, have.length ? have.map((s) => s.id) : ['main']), url: origin, previewUrl: draftPreviewUrl(origin) }))
  const [tried, setTried] = useState(false)
  const [review, setReview] = useState<SitesChange | null>(null)
  const [choice, setChoice] = useState<DocumentChoice>({})
  const { busy, error, setError, run } = useBusy()

  const clean = (s: Site): Site => ({ ...s, name: s.name.trim(), url: websiteOrigin(s.url) ?? s.url })
  const list = [...(today ? [today] : have), added]
  const sites = list.map((s, i) => (today || i === have.length ? clean(s) : s))
  const problems = websiteProblems(list)

  const check = (e: FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (problems.some((x) => Object.keys(x).length)) return
    // With `assign`, what would refuse the change (a frozen dataset, a locked type, a missing permission) refuses here.
    run(async () => setReview(await i18nApi(p.papi).putSites(sites, { assign: { sites: [sites[0].id] }, dryRun: true })))
  }
  const add = () => run(async () => {
    onBusy(true)
    try {
      await i18nApi(p.papi).putSites(sites, { assign: assignmentOf(sites, review?.unassigned?.types ?? [], choice), ...(review?.urlImpact?.conflicts.length ? { force: true } : {}) })
      await onAdded(sites[sites.length - 1])
    } finally { onBusy(false) }
  })

  if (review) return (
    <div className="space-y-5" data-testid="add-website-review">
      <DialogHeader>
        <DialogTitle>What changes</DialogTitle>
        <DialogDescription>Check this before you add {added.name.trim()} ({sites[sites.length - 1].url}).</DialogDescription>
      </DialogHeader>
      <Review change={review} sites={sites} choice={choice} onChoice={setChoice} busy={busy} />
      <FormError error={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={() => { setReview(null); setError(null) }} disabled={busy}><ArrowLeft />Back</Button>
        <Button type="button" onClick={add} disabled={busy} data-testid="add-website-confirm">{busy ? <Loader2 className="animate-spin" /> : <Plus />}{busy ? 'Adding the website' : 'Add website'}</Button>
      </DialogFooter>
    </div>
  )

  const problem = (i: number) => (tried ? problems[i] ?? {} : {})
  return (
    <form className="space-y-5" onSubmit={check} noValidate data-testid="add-website-names">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><Globe className="size-5" />{today ? 'Name both websites' : 'Name the new website'}</DialogTitle>
        <DialogDescription>Editors see the names when they choose where a document appears. Nothing changes until you confirm the next step.</DialogDescription>
      </DialogHeader>
      {today && (
        <WebsiteFields title="Your website today" site={today} problem={problem(0)} onChange={(patch) => setToday({ ...today, ...patch })}
          hint={isLocalOrigin(websiteOrigin(today.url) ?? '') ? <>This is a development address. Enter the public one if the website has it: links and sitemaps use it. Drafts still open on {originOf(today.previewUrl)}.</> : undefined} />
      )}
      <WebsiteFields title="New website" site={added} problem={problem(list.length - 1)} onChange={(patch) => setAdded({ ...added, ...patch })} autoFocus
        hint={isLocalOrigin(websiteOrigin(added.url) ?? '') ? 'This is a development address. Enter the public one if you know it, or change it later.' : undefined} />
      <FormError error={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onBack} disabled={busy}><ArrowLeft />Back</Button>
        <Button disabled={busy}>{busy && <Loader2 className="animate-spin" />}Continue</Button>
      </DialogFooter>
    </form>
  )
}

function WebsiteFields({ title, site, problem, onChange, hint, autoFocus }: {
  title: string; site: Site; problem: { id?: string; name?: string; url?: string }; onChange: (patch: Partial<Site>) => void; hint?: ReactNode; autoFocus?: boolean
}) {
  const id = useId()
  const field = (key: 'name' | 'id' | 'url', label: string, props: React.ComponentProps<typeof Input>, note?: ReactNode) => (
    <div className={cn('min-w-0 space-y-1.5', key === 'url' && 'sm:col-span-2')}>
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <Input id={`${id}-${key}`} value={site[key]} aria-invalid={!!problem[key] || undefined} aria-describedby={problem[key] || note ? `${id}-${key}-note` : undefined} {...props} />
      {(problem[key] || note) && <p id={`${id}-${key}-note`} className={cn('text-xs', problem[key] ? 'text-destructive' : 'text-muted-foreground')}>{problem[key] || note}</p>}
    </div>
  )
  return (
    <fieldset className="grid gap-4 rounded-lg border p-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
      <legend className="px-1 text-sm font-medium">{title}</legend>
      {field('name', 'Name', { onChange: (e) => onChange({ name: e.target.value }), autoFocus, placeholder: 'Main website' })}
      {field('id', 'Website ID', { onChange: (e) => onChange({ id: e.target.value.toLowerCase() }), className: 'font-mono text-xs', spellCheck: false }, 'Cannot change later.')}
      {field('url', 'Address', { onChange: (e) => onChange({ url: e.target.value }), className: 'font-mono text-xs', inputMode: 'url', spellCheck: false, placeholder: 'https://www.example.com' }, hint)}
    </fieldset>
  )
}

const names = (list: string[]) => (list.length > 4 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0])

/** What the dry run says, in the order a person asks: my documents, what both websites share, my addresses. */
function Review({ change, sites, choice, onChoice, busy }: { change: SitesChange; sites: Site[]; choice: DocumentChoice; onChoice: (c: DocumentChoice) => void; busy: boolean }) {
  const p = useProject()
  const first = sites[0].name
  const both = sites.length === 2 ? 'both websites' : 'every website'
  const types = p.schema.types.filter((t) => t.type === 'document' && !t.name.startsWith('separe.') && !isPerSite(t) && websiteType(t, p.project.settings))
  const shared = types.filter((t) => !isSiteScoped(t)).map((t) => t.title ?? t.name)
  const own = types.filter((t) => isSiteScoped(t)).map((t) => t.title ?? t.name)
  const choosing = own.length > 0
  const u = change.unassigned
  const impact = change.urlImpact
  const lost = (impact?.changed ?? 0) + (impact?.removed ?? 0)
  return (
    <div className="space-y-5">
      {u && (
        <section className="space-y-2" aria-labelledby="review-documents">
          <h3 id="review-documents" className="font-medium">{plural(u.documents, 'existing document')}</h3>
          <p className="text-muted-foreground">They stay on {first} unless you choose otherwise. You can change it later in each document.</p>
          <DocumentWebsites unassigned={u} sites={sites} choice={choice} onChange={onChoice} disabled={busy} />
        </section>
      )}
      {!u && choosing && (
        <section className="space-y-1" aria-labelledby="review-own" data-testid="review-own">
          <h3 id="review-own" className="font-medium">Where they are now</h3>
          <p className="text-muted-foreground">Documents of {names(own)} keep the websites they have. To show one on {sites[sites.length - 1].name} too, choose it in the document.</p>
        </section>
      )}
      {shared.length > 0 && (
        <section className="space-y-1" aria-labelledby="review-shared" data-testid="review-shared">
          <h3 id="review-shared" className="font-medium">{choosing ? `On ${both}` : `Every document will be on ${both}`}</h3>
          <p className="text-muted-foreground">
            {choosing ? <>All documents of {names(shared)}.</> : 'No document type lets its documents choose their websites yet.'} To choose per document, first open the type in <Link className="text-foreground underline underline-offset-4" to={p.to('schema')}>Schema</Link> and turn on “Each document chooses its websites” in its settings (<code className="font-mono text-xs">siteScoped</code> in a schema file). Then come back here.
          </p>
        </section>
      )}
      {!!change.elsewhere && (
        <Alert variant="warn"><AlertTitle>{plural(change.elsewhere, 'document')} will leave {first}</AlertTitle>
          <AlertDescription>They belong only to another website of this list, from an earlier time with several websites. Add {first} in each of them to keep them there.</AlertDescription></Alert>
      )}
      {!!impact?.conflicts.length && (
        <Alert variant="warn"><AlertTitle>Two documents would share an address</AlertTitle>
          <AlertDescription>{impact.conflicts.slice(0, 3).map((c) => c.path).join(', ')}{impact.conflicts.length > 3 ? ` and ${impact.conflicts.length - 3} more` : ''}. Only one of them opens there until you change a slug.</AlertDescription></Alert>
      )}
      <p className="text-muted-foreground" role={busy ? 'status' : undefined} data-testid="review-live">
        {busy ? 'Keep this window open. Thousands of documents can take a minute.'
          : lost ? `${plural(lost, 'page address', 'page addresses')} of ${first} will change or go away.`
          : `${first} stays online while the website is added, and its page addresses stay the same.${u ? ' No webhooks are sent.' : ''}`}
      </p>
    </div>
  )
}
