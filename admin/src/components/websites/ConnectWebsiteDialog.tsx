// "Connect a website" (Settings › Websites, the dashboard's Getting started checklist): address and framework → allow the
// origin (CORS) and set the draft preview URL with a secret → create a read token → the environment values for the
// framework's env file, and its guide. TES-960: when the project has a website at another address, it asks whether this
// is its new address or another website (AddWebsite.tsx).
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, Eye, Globe, KeyRound, Loader2, TriangleAlert } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { i18nApi, i18nKeys } from '@/lib/sites'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import type { ProjectSettings, Site, TokenCreated } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CodeBlock, OnceNote } from '@/components/app/common'
import { FormError, useBusy } from '@/components/project-setup/parts'
import { onboardingKey } from '@/components/onboarding/GettingStarted'
import { connectCase, connectedPreview, draftPreviewUrl, isLocalOrigin, originOf, separeUrlFor, urlPatterns, websiteOrigin } from '@/lib/connect-website'
import { AddWebsite } from './AddWebsite'

interface Framework { id: string; title: string; envFile: string; envPrefix: string; docs: string }
/** Each framework's environment file, variable prefix and guide. */
const FRAMEWORKS: Framework[] = [
  { id: 'next', title: 'Next.js', envFile: '.env.local', envPrefix: '', docs: 'guides/frameworks/nextjs.md' },
  { id: 'astro', title: 'Astro', envFile: '.env', envPrefix: '', docs: 'guides/frameworks/astro.md' },
  { id: 'sveltekit', title: 'SvelteKit', envFile: '.env', envPrefix: '', docs: 'guides/frameworks/sveltekit.md' },
  { id: 'nuxt', title: 'Nuxt', envFile: '.env', envPrefix: 'NUXT_', docs: 'guides/frameworks/nuxt.md' },
  { id: 'react-router', title: 'React Router', envFile: '.env', envPrefix: '', docs: 'guides/frameworks/react-router.md' },
  { id: 'angular', title: 'Angular', envFile: '.env', envPrefix: '', docs: 'guides/frameworks/angular.md' },
  { id: 'other', title: 'Other', envFile: '.env', envPrefix: '', docs: 'guides/frontend-integration.md' },
]
const OTHER = FRAMEWORKS[FRAMEWORKS.length - 1]

/**
 * Controlled, so the checklist can keep it mounted while the item it opened from turns done and disappears. `add`: opened
 * with "Add website": the address is another website's, so there is nothing to ask about today's one.
 */
export function ConnectWebsiteDialog({ open, onOpenChange, add = false }: { open: boolean; onOpenChange: (open: boolean) => void; add?: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const [locked, setLocked] = useState(false)
  // The project and the checklist refresh when the dialog closes. Earlier, a new preview origin would reload the page
  // for its CSP (TES-287) and lose the read token shown once.
  const change = (o: boolean) => {
    if (locked && !o) return // the website is being added: closing would hide how it ends
    onOpenChange(o)
    if (!o) for (const queryKey of [onboardingKey(p.pid), qk.project(p.pid), i18nKeys.unassigned(p.pid)]) qc.invalidateQueries({ queryKey })
  }
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl" showCloseButton={!locked}>
        {open && <ConnectWebsite add={add} onDone={() => change(false)} onBusy={setLocked} />}
      </DialogContent>
    </Dialog>
  )
}

const newSecret = () => {
  const b = new Uint8Array(24); crypto.getRandomValues(b)
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
/** What was connected, for the last step. */
interface Connected { origin: string; previewUrl: string; secret: string; /** another website next to the ones the project had */ added?: Site; /** the address this one replaced */ replaced?: string }

function ConnectWebsite({ add, onDone, onBusy }: { add: boolean; onDone: () => void; onBusy: (busy: boolean) => void }) {
  const p = useProject()
  const stored = p.project.settings
  const [url, setUrl] = useState(() => (add || stored.sites?.length ? '' : originOf(stored.preview?.url) ?? 'http://localhost:3000'))
  const [fw, setFw] = useState('next')
  const [step, setStep] = useState<'address' | 'choose' | 'add'>('address')
  /** The address as an origin and the settings on the server when it was entered (not cached ones). */
  const [at, setAt] = useState<{ origin: string; settings: ProjectSettings } | null>(null)
  const [answer, setAnswer] = useState<'replace' | 'add'>('add')
  /** What is wrong with the address, under its field. */
  const [wrong, setWrong] = useState('')
  const [done, setDone] = useState<Connected | null>(null)
  /** The website was added, and allowing its requests or the secret failed after it. */
  const [unfinished, setUnfinished] = useState<{ site: Site; error: unknown } | null>(null)
  const { busy, error, setError, run } = useBusy()
  const settingsNow = async () => (await p.papi.get<{ project: { settings: ProjectSettings } }>('')).project.settings
  const allow = async (origin: string) => { try { await p.papi.send('/cors', { body: { origin } }) } catch (err) { if (!(err instanceof ApiError && err.status === 409)) throw err } }
  // TES-746: {path} is each document's URL from Settings › Languages & URLs; say which patterns fill it.
  const patterns = urlPatterns(stored.i18n?.permalinks as Record<string, unknown> | undefined)
  const pathNote = (
    <p id="connect-path-note" className="text-xs text-muted-foreground" data-testid="connect-path-note">
      Previews open <code className="font-mono">/api/draft-mode/enable?redirect={'{path}'}</code>, where <code className="font-mono">{'{path}'}</code> is the document's URL
      {patterns.length
        ? <> from <Link className="underline underline-offset-4" to={p.to('settings', 'languages')} onClick={onDone}>Languages &amp; URLs</Link> ({patterns.slice(0, 2).map(([t, x]) => `${t}: ${x}`).join(', ')}{patterns.length > 2 ? ', …' : ''}).</>
        : <>: <code className="font-mono">/&lt;slug&gt;</code> until a type has a URL pattern in <Link className="underline underline-offset-4" to={p.to('settings', 'languages')} onClick={onDone}>Languages &amp; URLs</Link> (for pages under a prefix such as /blog).</>}
    </p>
  )

  /** The project's one website at this address: its first one, the same one again, or its new address. */
  const connectOne = async (origin: string, settings: ProjectSettings, replaced?: string) => {
    await allow(origin)
    const preview = connectedPreview(origin, settings.preview, newSecret)
    await p.papi.send('', { method: 'PATCH', body: { settings: { preview } } })
    setDone({ origin, previewUrl: preview.url, secret: preview.secret, replaced })
  }
  /** One of several websites: requests from its address and a secret, when the project has none. */
  const finish = async (site: Site, origin: string, added: boolean) => {
    const settings = await settingsNow()
    const secret = settings.preview?.secret || newSecret()
    if (secret !== settings.preview?.secret) await p.papi.send('', { method: 'PATCH', body: { settings: { preview: { secret } } } })
    for (const o of new Set([origin, originOf(site.url) ?? origin])) await allow(o)
    setDone({ origin: originOf(site.url) ?? origin, previewUrl: site.previewUrl || (settings.preview?.url ?? ''), secret, ...(added ? { added: site } : {}) })
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const origin = websiteOrigin(url)
    if (!origin) return setWrong('Enter an address like https://www.example.com or http://localhost:3000.')
    run(async () => {
      const settings = await settingsNow()
      const found = connectCase(origin, settings)
      setAt({ origin, settings })
      if (found.kind === 'known' || (add && found.kind === 'same')) {
        if (add) return setWrong(`${found.kind === 'known' ? found.site.name : 'Your website'} already has this address. Enter the address of the other website.`)
        const site = (found as { site: Site }).site
        if (!site.previewUrl && !settings.preview?.url) {
          const next = { ...site, previewUrl: draftPreviewUrl(origin) }
          await i18nApi(p.papi).putSites(settings.sites!.map((s) => (s.id === site.id ? next : s)))
          return finish(next, origin, false)
        }
        return finish(site, origin, false)
      }
      if (found.kind === 'more' || (add && found.kind === 'choose')) return setStep('add')
      if (found.kind === 'choose') {
        // From a development server to the public address, or the other way: the same website, most likely.
        setAnswer(isLocalOrigin(origin) || isLocalOrigin(found.current) ? 'replace' : 'add')
        return setStep('choose')
      }
      await connectOne(origin, settings)
    })
  }

  if (done) return <Done done={done} framework={fw} onDone={onDone} />
  if (unfinished) return (
    <div className="space-y-5">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><TriangleAlert className="size-5 text-amber-600" />{unfinished.site.name} is added, one step is left</DialogTitle>
        <DialogDescription>The website and its documents are saved. Allowing its requests (CORS) and checking the preview secret did not finish.</DialogDescription>
      </DialogHeader>
      <FormError error={error ?? unfinished.error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={busy}>Close</Button>
        <Button type="button" disabled={busy} onClick={() => run(() => finish(unfinished.site, at!.origin, true))}>{busy && <Loader2 className="animate-spin" />}Try again</Button>
      </DialogFooter>
    </div>
  )
  if (step === 'add' && at) return (
    <AddWebsite origin={at.origin} settings={at.settings} onBusy={onBusy} onBack={() => setStep(connectCase(at.origin, at.settings).kind === 'choose' && !add ? 'choose' : 'address')}
      onAdded={(site) => finish(site, at.origin, true).catch((err) => setUnfinished({ site, error: err }))} />
  )
  if (step === 'choose' && at) {
    const current = originOf(at.settings.preview?.url)!
    const option = (value: 'replace' | 'add', title: string, text: string) => (
      <label htmlFor={`connect-${value}`} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
        <RadioGroupItem value={value} id={`connect-${value}`} className="mt-0.5" />
        <span className="min-w-0 space-y-0.5"><span className="block text-sm font-medium">{title}</span><span className="block text-sm text-muted-foreground [overflow-wrap:anywhere]">{text}</span></span>
      </label>
    )
    return (
      <form className="space-y-5" data-testid="connect-choose" onSubmit={(e) => { e.preventDefault(); if (answer === 'add') setStep('add'); else run(() => connectOne(at.origin, at.settings, current)) }}>
        <DialogHeader>
          <DialogTitle>Is this another website?</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">This project's website is {current}. You entered {at.origin}.</DialogDescription>
        </DialogHeader>
        <RadioGroup value={answer} onValueChange={(v) => setAnswer(v as 'replace' | 'add')} aria-label="Is this another website?" className="gap-2">
          {option('replace', "Replace your website's address", `The same website, now at ${at.origin}. Draft previews open there. Documents stay as they are.`)}
          {option('add', 'Add another website', 'Both websites show content of this project. You choose which documents appear where.')}
        </RadioGroup>
        <FormError error={error} />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => { setError(null); setStep('address') }}><ArrowLeft />Back</Button>
          <Button disabled={busy}>{busy && <Loader2 className="animate-spin" />}{answer === 'replace' ? 'Replace address' : 'Continue'}</Button>
        </DialogFooter>
      </form>
    )
  }
  return (
    <form className="space-y-5" onSubmit={submit} noValidate>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><Globe className="size-5" />{add ? 'Add another website' : 'Connect your website'}</DialogTitle>
        <DialogDescription>{add ? 'It shows content of this project, next to the websites you have.' : 'Separe allows requests from this address (CORS) and sets up draft previews. A development server works too; add the production address later.'}</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="connect-url">Website address</Label>
        <Input id="connect-url" inputMode="url" autoComplete="url" spellCheck={false} value={url} onChange={(e) => { setUrl(e.target.value); setWrong(''); setError(null) }} autoFocus placeholder={add ? 'https://blog.example.com' : 'https://www.example.com'}
          aria-invalid={!!wrong || undefined} aria-describedby={wrong ? 'connect-url-wrong' : 'connect-path-note'} />
        {wrong && <p id="connect-url-wrong" role="alert" className="text-xs text-destructive">{wrong}</p>}
        {pathNote}
      </div>
      <div className="space-y-2">
        <Label htmlFor="connect-framework">Framework</Label>
        <Select value={fw} onValueChange={setFw}>
          <SelectTrigger id="connect-framework" className="w-full sm:w-64"><SelectValue placeholder="Choose" /></SelectTrigger>
          <SelectContent>{FRAMEWORKS.map((x) => <SelectItem key={x.id} value={x.id}>{x.title}</SelectItem>)}</SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">Picks the environment file and the guide.</p>
      </div>
      <FormError error={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : !add && <Globe />}{add ? 'Continue' : 'Connect website'}</Button>
      </DialogFooter>
    </form>
  )
}

/** The last step: what is set up, the read token and the values for the website's env file. */
function Done({ done, framework, onDone }: { done: Connected; framework: string; onDone: () => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const [token, setToken] = useState<TokenCreated | null>(null)
  const { busy, error, run } = useBusy()
  const f = FRAMEWORKS.find((x) => x.id === framework) ?? OTHER
  const createToken = () => run(async () => {
    setToken(await p.papi.send<TokenCreated>('/tokens', { body: { label: `Website ${new URL(done.origin).host} (read)`, role: 'viewer' } }))
    qc.invalidateQueries({ queryKey: ['tokens', p.pid] })
  })
  const env = [
    `${f.envPrefix}SEPARE_URL=${separeUrlFor(location.origin, p.api?.url)}`,
    `${f.envPrefix}SEPARE_PROJECT_ID=${p.pid}`,
    `${f.envPrefix}SEPARE_DATASET=${p.project.settings.defaultDataset}`,
    `${f.envPrefix}SEPARE_READ_TOKEN=${token?.secret ?? '<create a read token above>'}`,
    `${f.envPrefix}SEPARE_PREVIEW_SECRET=${done.secret}`,
  ].join('\n')
  const link = 'underline underline-offset-4'
  return (
    <div className="space-y-5" data-testid="connect-done">
      <DialogHeader>
        <DialogTitle>{done.added ? `${done.added.name} is added` : 'Website connected'}</DialogTitle>
        <DialogDescription>Put these values in <code className="font-mono">{f.envFile}</code> of your {f.title === 'Other' ? 'site' : `${f.title} site`}; never commit that file.</DialogDescription>
      </DialogHeader>
      <ul className="space-y-1.5 text-sm">
        <li className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-emerald-600" /><span className="min-w-0">Requests from <span className="font-medium break-all">{done.origin}</span> are allowed (CORS){done.replaced && <>. {done.replaced} is still allowed too: remove it in <Link className={link} to={p.to('settings', 'api', 'cors')} onClick={onDone}>CORS origins</Link> when nothing runs there</>}</span></li>
        {done.previewUrl && <li className="flex gap-2"><Eye className="mt-0.5 size-4 shrink-0 text-emerald-600" /><span className="min-w-0">Draft previews open <code className="font-mono text-xs break-all">{done.previewUrl}</code> (change it in <Link className={link} to={p.to('settings', 'websites')} onClick={onDone}>Websites</Link>)</span></li>}
        <li className="flex gap-2"><KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" />{token ? 'Read token created, in the values below' : 'The website needs a read token for drafts and private datasets'}</li>
      </ul>
      {!token && <Button type="button" onClick={createToken} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <KeyRound />}Create a read token</Button>}
      <div className="space-y-2">
        <CodeBlock label={f.envFile} code={env} lang="env" />
        {token && <OnceNote lead="Copy these values now, the read token is not shown again." />}
      </div>
      <FormError error={error} />
      {done.added && (
        <div className="space-y-1 text-sm" data-testid="connect-site-filter">
          <p className="font-medium">Now tell each website which documents are its own</p>
          <p className="text-muted-foreground">Add <code className="font-mono text-xs">$site in _sites</code> to the queries of both websites, with <code className="font-mono text-xs">{done.added.id}</code> as <code className="font-mono text-xs">$site</code> here. Without it, a list also shows documents of the other website. <Link className="font-medium text-foreground underline underline-offset-4" to={p.to('help', 'guides', 'multisite')} onClick={onDone}>Multisite guide</Link></p>
        </div>
      )}
      <p className="text-sm text-muted-foreground">Next: the <Link className="font-medium text-foreground underline underline-offset-4" to={p.to('help', ...f.docs.replace(/\.md$/, '').split('/'))} onClick={onDone}>{f.title === 'Other' ? 'frontend integration' : f.title} guide</Link> shows the data module, previews and revalidation{done.added && <>. A <Link className={link} to={p.to('settings', 'api', 'webhooks')} onClick={onDone}>webhook</Link> tells the website when something is published</>}.</p>
      <DialogFooter><Button onClick={onDone}><Check />Done</Button></DialogFooter>
    </div>
  )
}
