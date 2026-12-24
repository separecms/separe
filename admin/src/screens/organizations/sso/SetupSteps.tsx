// TES-582: the four steps of single sign-on. A finished step folds to one line; the next one is open.
import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Check, Loader2, LogIn, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { ssoApi, type SsoDomain, type SsoPreset, type SsoProvider, type SsoStep, type SsoTest } from '@/lib/sso'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { ActionError, CopyButton } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { PasswordInput } from '@/components/app/PasswordInput'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'
import { cn } from '@/lib/utils'
import type { SsoCard } from './shared'

const TITLE: Record<SsoStep, string> = { provider: 'Connect your provider', domain: 'Verify your domain', test: 'Test the sign-in', enable: 'Turn it on' }
export const PRESET: Record<SsoPreset, { name: string; hint: string }> = {
  google: { name: 'Google Workspace', hint: 'Company accounts, not gmail.com' },
  entra: { name: 'Microsoft Entra ID', hint: 'Microsoft 365, formerly Azure AD' },
  okta: { name: 'Okta', hint: 'Your Okta organization' },
  other: { name: 'Other', hint: 'Any OpenID Connect provider' },
}

export function SetupSteps(p: SsoCard & { tested: boolean }) {
  const { v, tested } = p
  // The next step is always open, and one more: the one somebody chose, or the test somebody came back from.
  const [open, setOpen] = useState<SsoStep | 'none' | null>(null)
  const chosen = open ?? (tested ? 'test' : null)
  const done = (id: SsoStep) => !!v.steps.find((s) => s.id === id)?.done
  const summary: Record<SsoStep, ReactNode> = {
    provider: v.configured ? `${PRESET[(v.draft ?? v.live)!.provider].name}, ${host((v.draft ?? v.live)!.issuer)}` : 'Google Workspace, Microsoft Entra ID, Okta or another one',
    domain: v.domains.filter((d) => d.verified).map((d) => d.domain).join(', ') || 'Shows that addresses at your domain are yours',
    test: v.test?.ok && done('test') ? <>Worked <TimeAgo date={v.test.at} />{v.test.email && <> with {v.test.email}</>}</> : 'Sign in once to see that it works, before anybody else does',
    enable: v.enabled && !v.draft ? 'People can sign in with your provider' : v.draft && v.enabled ? 'The new settings are not in use yet' : 'Nothing changes for people until you do',
  }
  const body: Record<SsoStep, ReactNode> = {
    provider: <ProviderForm key={`${v.draft?.issuer ?? ''}${v.live?.issuer ?? ''}`} {...p} onSaved={() => setOpen(null)} />,
    domain: <Domains {...p} />, test: <TestStep {...p} />, enable: <EnableStep {...p} onDone={() => setOpen(null)} />,
  }
  return (
    <section className="overflow-hidden rounded-xl border bg-card" aria-label="Setup" data-testid="sso-steps">
      {v.draft && v.enabled && <DraftNotice {...p} />}
      <ol className="divide-y">
        {v.steps.map((s, i) => {
          const isOpen = v.next === s.id || chosen === s.id
          return (
            <li key={s.id} id={`sso-step-${s.id}`} data-step={s.id} data-done={s.done} data-open={isOpen} aria-current={v.next === s.id ? 'step' : undefined}>
              <div className="flex items-start gap-3 px-4 py-4 sm:px-5">
                <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums', s.done ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : v.next === s.id ? 'border-primary text-primary' : 'text-muted-foreground')} aria-hidden>
                  {s.done ? <Check className="size-4" /> : i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-sm leading-7 font-semibold">{TITLE[s.id]}<span className="sr-only">{s.done ? ' (done)' : v.next === s.id ? ' (next)' : ''}</span></h2>
                  <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{summary[s.id]}</p>
                </div>
                {v.next !== s.id && <Button variant="ghost" size="sm" aria-expanded={isOpen} aria-label={`${isOpen ? 'Close' : s.done ? 'Change' : 'Open'}: ${TITLE[s.id]}`} onClick={() => setOpen(isOpen ? 'none' : s.id)}>{isOpen ? 'Close' : s.done ? (s.id === 'test' ? 'Test again' : s.id === 'enable' ? 'Details' : 'Change') : 'Open'}</Button>}
              </div>
              {isOpen && <div className="px-4 pb-5 sm:px-5 sm:pl-15">{body[s.id]}</div>}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
const host = (issuer: string) => { try { return new URL(issuer).host } catch { return issuer } }

function DraftNotice({ oid, put, canManage }: SsoCard) {
  const drop = useMutation({ mutationFn: () => ssoApi.dropDraft(oid), onSuccess: (r) => { put(r); toast.success('The new settings were discarded') }, onError: toastError })
  return (
    <Notice bar="top" tone="info" title="You changed the provider settings" data-testid="sso-draft"
      actions={canManage && <Button size="sm" variant="outline" disabled={drop.isPending} onClick={() => drop.mutate()}>Discard the new settings</Button>}>
      People still sign in with the current ones. Test the new ones, then use them.
    </Notice>
  )
}

/** A value to copy into the settings of somebody else's product. */
export function CopyValue({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      <div className="flex items-center gap-2"><code className="min-w-0 flex-1 rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs break-all" data-testid={testId}>{value}</code><CopyButton text={value} ariaLabel={`Copy: ${label}`} /></div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ 1. the provider
const B = ({ children }: { children: ReactNode }) => <span className="font-medium text-foreground">{children}</span>
const WHERE: Record<SsoPreset, ReactNode[]> = {
  google: [
    <>Open the <B>Google Cloud console</B> with an administrator account of your company and choose a project.</>,
    <>Under <B>Google Auth Platform › Audience</B>, choose the user type <B>Internal</B>.</>,
    <>Under <B>Clients</B>, create a client of the type <B>Web application</B>. Add the address below under <B>Authorized redirect URIs</B>.</>,
    <>Copy the client ID and the client secret. Google shows the secret only once.</>,
  ],
  entra: [
    <>Open the <B>Microsoft Entra admin center</B>, then <B>App registrations › New registration</B>.</>,
    <>Choose accounts in <B>this organizational directory only</B> (single tenant). As redirect address choose <B>Web</B> and enter the address below.</>,
    <>On the page <B>Overview</B>, copy the <B>Application (client) ID</B> and the <B>Directory (tenant) ID</B>.</>,
    <>Under <B>Certificates &amp; secrets</B>, make a client secret and copy its <B>Value</B>, not its ID.</>,
  ],
  okta: [
    <>In the <B>Okta Admin Console</B>, open <B>Applications › Create App Integration</B>.</>,
    <>Choose <B>OIDC - OpenID Connect</B> and <B>Web Application</B>. Enter the address below under <B>Sign-in redirect URIs</B>.</>,
    <>Under <B>Assignments</B>, choose who may use it.</>,
    <>Copy the client ID and the client secret.</>,
  ],
  other: [
    <>Register a <B>confidential web application</B> at your provider, with the authorization code flow and the address below as its redirect address.</>,
    <>Allow the scopes <B>openid</B>, <B>email</B> and <B>profile</B>.</>,
    <>Copy the issuer address, the client ID and the client secret.</>,
  ],
}
const tenantOf = (s: SsoProvider | null) => (s?.provider === 'entra' ? /\/([^/]+)\/v2\.0$/.exec(s.issuer)?.[1] ?? s.issuer : s?.issuer ?? '')

function ProviderForm({ v, oid, canManage, put, stepUp, onSaved }: SsoCard & { onSaved: () => void }) {
  const now = v.draft ?? v.live
  const [preset, setPreset] = useState<SsoPreset>(now?.provider ?? 'google')
  const [issuer, setIssuer] = useState(tenantOf(now))
  const [clientId, setClientId] = useState(now?.clientId ?? '')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const kept = !!now && now.provider === preset && (preset === 'google' || issuer.trim() === tenantOf(now))
  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      const r = await stepUp({ action: 'sso', title: 'Save the provider settings?', confirmLabel: 'Save', description: 'They are used after a test.' },
        // A mistake in the settings belongs to the form, not to the confirmation: it ends that dialog.
        (proof) => ssoApi.provider(oid, { provider: preset, ...(preset === 'google' ? {} : { issuer: issuer.trim() }), clientId: clientId.trim(), ...(secret ? { clientSecret: secret } : {}), ...proof })
          .catch((err) => { if (err instanceof ApiError && err.code === 'invalid_sso_settings') return { refused: err }; throw err }))
      if (r && 'refused' in r) setError(r.refused)
      else if (r) { setSecret(''); put(r); toast.success('Saved. Your provider answers.'); onSaved() }
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const field = error instanceof ApiError ? (error.details as { field?: string } | undefined)?.field : undefined
  const bad = (f: string) => (field === f ? true : undefined)
  return (
    <form className="max-w-2xl space-y-5" onSubmit={save} data-testid="sso-provider-form">
      <fieldset disabled={!canManage || busy} className="space-y-5">
        <RadioGroup value={preset} onValueChange={(x) => { setPreset(x as SsoPreset); setIssuer(now?.provider === x ? tenantOf(now) : ''); setError(null) }} aria-label="Provider" className="grid-cols-2 gap-2">
          {(Object.keys(PRESET) as SsoPreset[]).map((id) => (
            <label key={id} className={cn('flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-sm hover:bg-accent/50', preset === id && 'border-primary bg-primary/5')}>
              <RadioGroupItem value={id} className="mt-0.5" data-testid={`sso-preset-${id}`} /><span className="min-w-0"><span className="block font-medium">{PRESET[id].name}</span><span className="block text-xs text-muted-foreground">{PRESET[id].hint}</span></span>
            </label>
          ))}
        </RadioGroup>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground marker:text-muted-foreground" data-testid="sso-instructions">{WHERE[preset].map((s, i) => <li key={i} className="pl-1">{s}</li>)}</ol>
        <div className="space-y-1.5">
          <CopyValue label="Redirect address" value={v.redirectUri} testId="sso-redirect-uri" />
          <p className="text-xs text-muted-foreground">It belongs to this organization only. Enter exactly this address, without a wildcard.</p>
        </div>
        {preset !== 'google' && (
          <div className="space-y-1.5">
            <Label htmlFor="sso-issuer">{preset === 'entra' ? 'Directory (tenant) ID' : preset === 'okta' ? 'Okta address' : 'Issuer address'}</Label>
            <Input id="sso-issuer" value={issuer} onChange={(e) => setIssuer(e.target.value)} required spellCheck={false} autoComplete="off" aria-invalid={bad('issuer')} placeholder={preset === 'entra' ? '11111111-2222-3333-4444-555555555555' : preset === 'okta' ? 'https://company.okta.com' : 'https://id.company.com'} />
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="sso-client-id">{preset === 'entra' ? 'Application (client) ID' : 'Client ID'}</Label>
          <Input id="sso-client-id" value={clientId} onChange={(e) => setClientId(e.target.value)} required spellCheck={false} autoComplete="off" aria-invalid={bad('clientId')} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="sso-client-secret">Client secret</Label>
          <PasswordInput id="sso-client-secret" value={secret} onChange={(e) => setSecret(e.target.value)} required={!kept} autoComplete="new-password" aria-invalid={bad('clientSecret')} aria-describedby="sso-secret-hint" placeholder={kept ? 'Stored' : undefined} />
          <p id="sso-secret-hint" className="text-xs text-muted-foreground">{kept ? 'Leave it empty to keep the stored one.' : now ? 'Another provider needs its own secret.' : 'Separe encrypts it and never shows it again.'}</p>
        </div>
      </fieldset>
      {!!error && <ActionError error={error} title="Could not save the settings" />}
      {canManage && <Button type="submit" disabled={busy} aria-busy={busy || undefined} data-testid="sso-save-provider">{busy && <Loader2 className="animate-spin" />}Save and check</Button>}
    </form>
  )
}

// ------------------------------------------------------------------------------------------------ 2. domains
function Domains({ v, oid, canManage, put, stepUp }: SsoCard) {
  const [domain, setDomain] = useState('')
  const add = useMutation({
    mutationFn: async () => { await ssoApi.addDomain(oid, domain.trim()); return ssoApi.get(oid) },
    onSuccess: (r) => { put(r); setDomain('') },
  })
  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-sm text-muted-foreground">Only people with an address at a verified domain can sign in with your provider. Subdomains count separately.</p>
      {v.domains.length > 0 && <ul className="divide-y rounded-lg border" data-testid="sso-domains">{v.domains.map((d) => <DomainRow key={d.id} d={d} {...{ v, oid, canManage, put, stepUp }} />)}</ul>}
      {canManage && (
        <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (domain.trim()) add.mutate() }}>
          <div className="min-w-0 flex-1 space-y-1.5"><Label htmlFor="sso-domain">{v.domains.length ? 'Another domain' : 'Domain of your email addresses'}</Label><Input id="sso-domain" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="company.com" spellCheck={false} autoComplete="off" /></div>
          <Button type="submit" variant={v.domains.length ? 'outline' : 'default'} disabled={!domain.trim() || add.isPending} data-testid="sso-add-domain">{add.isPending ? <Loader2 className="animate-spin" /> : <Plus />}Add</Button>
        </form>
      )}
      {!!add.error && <ActionError error={add.error} title="Could not add the domain" />}
    </div>
  )
}
function DomainRow({ d, v, oid, canManage, put, stepUp }: Omit<SsoCard, 'org'> & { d: SsoDomain }) {
  const check = useMutation({ mutationFn: () => ssoApi.verifyDomain(oid, d.id), onSuccess: (r) => { put(r); toast.success(`${d.domain} is verified`) } })
  const last = d.verified && v.domains.filter((x) => x.verified).length === 1
  const remove = async () => {
    try {
      const r = await stepUp({ action: 'sso', title: `Remove ${d.domain}?`, confirmLabel: 'Remove', destructive: true, description: last && v.enabled ? `It is the last verified domain: nobody can sign in with your provider then${v.required ? ', and single sign-on is not required any more' : ''}.` : `People with an address at ${d.domain} cannot sign in with your provider then.` },
        (proof) => ssoApi.removeDomain(oid, d.id, proof))
      if (r) { put(r); toast.success(`${d.domain} was removed`) }
    } catch (e) { toastError(e) }
  }
  return (
    <li className="space-y-3 p-3 sm:p-4" data-domain={d.domain}>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-sm font-medium break-all">{d.domain}</span>
        <ToneBadge tone={d.verified ? 'ok' : 'warn'}>{d.verified ? 'Verified' : 'Not verified'}</ToneBadge>
        {canManage && <Button variant="ghost" size="icon-sm" aria-label={`Remove ${d.domain}`} onClick={() => void remove()}><Trash2 /></Button>}
      </div>
      {!d.verified && (
        <>
          <p className="text-sm text-muted-foreground">Add this TXT record where your domain is managed, then check it. It can take up to an hour to show.</p>
          <CopyValue label="Name" value={d.record.name} /><CopyValue label="Value" value={d.record.value} testId="sso-txt-value" />
          {check.error && <ActionError error={check.error} />}
          {canManage && <Button size="sm" onClick={() => check.mutate()} disabled={check.isPending} data-testid="sso-verify-domain">{check.isPending && <Loader2 className="animate-spin" />}Check now</Button>}
          <p className="text-xs text-muted-foreground">On your own server without a public domain? An instance admin can confirm it in Server admin › Sign-in methods.</p>
        </>
      )}
    </li>
  )
}

// ------------------------------------------------------------------------------------------------ 3. the test
function TestStep({ v, oid, canManage }: SsoCard) {
  const test = useMutation({ mutationFn: () => ssoApi.test(oid), onSuccess: (r) => { window.location.assign(r.url) } })
  const busy = test.isPending || test.isSuccess
  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-sm text-muted-foreground">You go to your provider, sign in there and come back here. Nobody else notices, and you stay signed in as you are.</p>
      {v.test && v.test.current && <TestResult t={v.test} />}
      {v.test && !v.test.current && <p className="text-sm text-muted-foreground">The settings changed since the last test.</p>}
      {!!test.error && <ActionError error={test.error} title="Could not start the test" />}
      {canManage && <Button onClick={() => test.mutate()} disabled={!v.configured || busy} variant={v.test?.ok && v.test.current && v.test.counts ? 'outline' : 'default'} data-testid="sso-test-button">{busy ? <Loader2 className="animate-spin" /> : <LogIn />}{v.test?.current ? 'Test again' : 'Test the sign-in'}</Button>}
      {!v.configured && <p className="text-xs text-muted-foreground">Enter the settings of your provider first.</p>}
    </div>
  )
}
/** What came back from the provider, in plain words. */
export function TestResult({ t }: { t: SsoTest }) {
  if (!t.ok) return (
    <Notice tone="bad" title="The test did not work" data-testid="sso-test-result">
      <p>{t.explanation}.</p>
      {t.providerError && <p className="text-xs">Your provider said: <code className="font-mono">{t.providerError}</code></p>}
      <p className="text-xs">{t.reference && <>Reference {t.reference}, </>}<TimeAgo date={t.at} /></p>
    </Notice>
  )
  return (
    <Notice tone={t.verifiedDomain === false ? 'warn' : 'ok'} title="It works" data-testid="sso-test-result">
      <p>Your provider sent <span className="font-medium text-foreground">{t.name ? `${t.name}, ` : ''}{t.email ?? 'a person without an address'}</span>.</p>
      <p>{t.sameAccount ? 'That is your own account here.' : 'That is not the address of your account here. Requiring single sign-on needs a test with your own.'}</p>
      {t.verifiedDomain === false && t.domain && <p>{t.domain} is not verified yet, so this person could not sign in.</p>}
      {t.vouched === true && <p>It also says that the address is verified, so people get in at once.</p>}
      {t.vouched === false && <p data-testid="sso-test-unvouched">Your provider does not say that the address is verified. So Separe asks people to confirm theirs once, at their first sign-in. To avoid that, let the provider send the claim <code className="font-mono text-xs">email_verified</code>.</p>}
      {!t.counts && <p>This test is older than a day or was done by {t.by.email ?? 'somebody else'}. Test again before you turn it on.</p>}
    </Notice>
  )
}

// ------------------------------------------------------------------------------------------------ 4. on
function EnableStep({ v, oid, org, canManage, put, stepUp, onDone }: SsoCard & { onDone: () => void }) {
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const again = v.enabled && !!v.draft
  const ready = v.steps.every((s) => s.done || s.id === 'enable') && !!v.test?.counts
  const enable = async () => {
    setBusy(true); setError(null)
    try {
      const r = await stepUp({ action: 'sso', always: true, title: again ? 'Use the new settings?' : 'Turn single sign-on on?', confirmLabel: again ? 'Use them' : 'Turn on',
        description: again ? 'From now on people sign in with the new settings. After a change of the provider they connect their account once more.' : `People with an address at ${v.domains.filter((d) => d.verified).map((d) => d.domain).join(', ')} can sign in to ${org.name} with your provider. Other ways to sign in stay.` },
      (proof) => ssoApi.enable(oid, proof))
      if (r) { put(r); onDone(); toast.success(again ? 'The new settings are in use' : 'Single sign-on is on', r.peopleDisconnected ? { description: `${r.peopleDisconnected} ${r.peopleDisconnected === 1 ? 'person connects' : 'people connect'} their account again at the next sign-in.` } : undefined) }
    } catch (e) { setError(e) } finally { setBusy(false) }
  }
  if (v.enabled && !v.draft) return <div className="max-w-2xl space-y-3"><p className="text-sm text-muted-foreground">People choose “Continue with single sign-on” on the sign-in page. This address leads there directly, for example from a portal:</p><CopyValue label="Sign-in address" value={v.startUrl} testId="sso-start-url" /></div>
  return (
    <div className="max-w-2xl space-y-4">
      <p className="text-sm text-muted-foreground">People keep the ways to sign in they have. Requiring single sign-on is a separate choice afterwards.</p>
      {!!error && <ActionError error={error} />}
      {canManage && <Button onClick={() => void enable()} disabled={!ready || busy} data-testid="sso-enable">{busy && <Loader2 className="animate-spin" />}{again ? 'Use the new settings' : 'Turn on single sign-on'}</Button>}
      {!ready && <p className="text-xs text-muted-foreground">{v.next === 'enable' ? 'Test the sign-in yourself first: a test counts for a day.' : 'Finish the steps above first.'}</p>}
    </div>
  )
}
