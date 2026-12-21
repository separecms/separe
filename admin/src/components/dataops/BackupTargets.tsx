// TES-442: the one backup target UI, for project snapshots (Settings › Backups) and server backups (Server admin › Services ›
// Backups › Settings). The form is drawn from the server's kind registry (src/dataops/targets/index.ts): each kind shows
// only its fields, with their help, conditional fields (showIf) and warnings. The connection test names its failure and,
// for SFTP, asks to confirm the server's host key fingerprint before anything is sent.
import { useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, HardDrive, KeyRound, Loader2, Pencil, Play, ShieldAlert, Trash2, TriangleAlert, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { ago } from '@/lib/time'
import { cn } from '@/lib/utils'
import type { BackupTarget, FieldSpec, KindSpec, TargetTestResult } from '@/lib/dataops'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Notice } from '@/components/app/Notice'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { confirmDialog } from '@/components/app/confirm'
import { noAutofill } from '@/lib/autofill'
import { toastError } from '@/lib/toast'


/** The calls both screens provide (project: /v1/projects/:id/backup/targets, organization: /v1/organizations/:oid/backups/targets, server: /v1/instance/backups/targets). */
export interface TargetsApi {
  create(body: Record<string, unknown>): Promise<unknown>
  update(id: string, body: Record<string, unknown>): Promise<unknown>
  remove(id: string): Promise<unknown>
  test(id: string): Promise<TargetTestResult>
}

/** One line describing where a target stores its data. */
export function describeTarget(t: BackupTarget, builtinPath?: string): string {
  const c = t.config as Record<string, string | number | undefined>
  if (t.organization) return 'Shared by the organization: each project has its own part'
  const at = (host: unknown, port: unknown, def: number) => `${host}${port && Number(port) !== def ? `:${port}` : ''}`
  switch (t.kind) {
    case 'local': return t.builtin ? builtinPath ?? 'Server disk (data directory)' : String(c.path)
    case 's3': { let host = 'AWS S3'; try { if (c.endpoint) host = new URL(String(c.endpoint)).host } catch { /* shown as is */ } return `${host} · ${c.bucket}${c.prefix ? `/${c.prefix}` : ''}` }
    case 'sftp': return `sftp://${c.user}@${at(c.host, c.port, 22)}/${c.path ?? ''}`
    case 'ftp': return `${c.tls === 'none' ? 'ftp' : 'ftps'}://${c.user}@${at(c.host, c.port, c.tls === 'implicit' ? 990 : 21)}/${c.path ?? ''}`
    case 'rclone': return String(c.remote)
    case 'separe': return `${c.url} · ${c.projectId}`
    default: return `${t.kind}: this kind no longer exists, use an rclone target`
  }
}

// ------------------------------------------------------------------ the list
export function TargetCards({ targets, api, onChanged, onEdit, describe = describeTarget, badges, toggle, locked, removeDescription }: {
  targets: BackupTarget[]
  api: TargetsApi
  onChanged: () => void
  onEdit: (t: BackupTarget) => void
  describe?: (t: BackupTarget) => string
  badges?: (t: BackupTarget) => ReactNode
  toggle?: (t: BackupTarget) => { checked: boolean; onChange: (on: boolean) => void } | null
  /** TES-925: shown only: no test, edit or remove (a target of the organization, or one that waits for its policy). */
  locked?: (t: BackupTarget) => boolean
  removeDescription: string
}) {
  const [testing, setTesting] = useState<string | null>(null)
  const [hostKey, setHostKey] = useState<{ target: BackupTarget; result: TargetTestResult } | null>(null)
  const test = async (t: BackupTarget) => {
    setTesting(t.id)
    try {
      const r = await api.test(t.id)
      if (r.ok) toast.success(`${t.name}: connection OK`, { description: r.message })
      else if (r.code === 'host_key_unconfirmed' && r.details?.hostKey) setHostKey({ target: t, result: r })
      else toast.error(`${t.name}: test failed`, { description: r.hint ? `${r.message}. ${r.hint}` : r.message })
      onChanged()
    } catch (e) { toastError(e) } finally { setTesting(null) }
  }
  const remove = async (t: BackupTarget) => {
    if (!(await confirmDialog({ title: `Remove target “${t.name}”?`, description: removeDescription, confirmLabel: 'Remove target', destructive: true }))) return
    try { await api.remove(t.id); onChanged() } catch (e) { toastError(e) }
  }
  return (
    <>
      <ul className="grid gap-3 sm:grid-cols-2" data-testid="backup-targets">
        {targets.map((t) => {
          const sw = toggle?.(t)
          const where = describe(t)
          return (
            <li key={t.id} className={cn('flex min-w-0 flex-col gap-3 rounded-xl border p-4', sw && !sw.checked && 'bg-muted/30')} data-target={t.id}>
              <div className="flex items-start gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50"><HardDrive className="size-4 text-muted-foreground" /></div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{t.name}</span><Badge variant="secondary" className="font-normal">{t.kind}</Badge>{badges?.(t)}</div>
                  <div className="truncate text-xs text-muted-foreground" title={where}>{where}</div>
                </div>
                {sw && <Switch checked={sw.checked} onCheckedChange={sw.onChange} aria-label={`Back up to ${t.name}`} />}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  {t.lastTest ? (t.lastTest.ok ? <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600" /> : <XCircle className="size-3.5 shrink-0 text-destructive" />) : null}
                  <span className="truncate" title={t.lastTest?.message}>{t.lastTest ? `${t.lastTest.ok ? 'OK' : 'Failed'} · ${ago(t.lastTest.at)}` : t.builtin ? 'Built in' : t.organization ? 'Set by the organization' : 'Not tested yet'}</span>
                </span>
                {!locked?.(t) && <div className="flex shrink-0 items-center gap-1">
                  <Button variant="outline" size="sm" onClick={() => test(t)} disabled={testing === t.id}>{testing === t.id ? <Loader2 className="animate-spin" /> : <Play />}Test</Button>
                  {!t.builtin && <><Button variant="ghost" size="icon-sm" aria-label={`Edit ${t.name}`} onClick={() => onEdit(t)}><Pencil /></Button><Button variant="ghost" size="icon-sm" aria-label={`Remove ${t.name}`} onClick={() => remove(t)}><Trash2 /></Button></>}
                </div>}
              </div>
            </li>
          )
        })}
      </ul>
      <HostKeyDialog pending={hostKey} onOpenChange={(o) => !o && setHostKey(null)}
        onTrust={async (t, key) => { await api.update(t.id, { config: { hostKey: key } }); setHostKey(null); onChanged(); await test(t) }} />
    </>
  )
}

/** SFTP: the server's host key, shown before it is trusted. Saving it pins it; rclone then refuses any other key. */
function HostKeyDialog({ pending, onOpenChange, onTrust }: { pending: { target: BackupTarget; result: TargetTestResult } | null; onOpenChange: (o: boolean) => void; onTrust: (t: BackupTarget, key: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const d = (pending?.result.details ?? {}) as { host?: string; port?: number; keyType?: string; fingerprint?: string; hostKey?: string }
  const type = (d.keyType ?? '').replace(/^ssh-|^ecdsa-sha2-/, '').toUpperCase()
  return (
    <Dialog open={!!pending} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="host-key-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><KeyRound className="size-4" />Confirm the server’s host key</DialogTitle>
          <DialogDescription>The first connection to {d.host}{d.port && d.port !== 22 ? `:${d.port}` : ''}. Compare the fingerprint with the one your provider or server shows. After you trust it, any other key is refused.</DialogDescription>
        </DialogHeader>
        <dl className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm">
          <div><dt className="text-xs text-muted-foreground">Key type</dt><dd className="font-medium">{type || d.keyType}</dd></div>
          <div className="min-w-0"><dt className="text-xs text-muted-foreground">SHA256 fingerprint</dt><dd className="break-all font-mono text-xs" data-testid="host-key-fingerprint">{d.fingerprint}</dd></div>
        </dl>
        <p className="text-xs text-muted-foreground">Hetzner Storage Box: the fingerprints are in Hetzner’s docs (Storage Box › SSH host keys). Your own server: <code className="text-[11px]">ssh-keygen -lf /etc/ssh/ssh_host_{(d.keyType ?? 'ssh-ed25519').replace(/^ssh-|^ecdsa-sha2-.*/, (m) => (m.startsWith('ecdsa') ? 'ecdsa' : ''))}_key.pub</code>.</p>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" disabled={busy || !d.hostKey} onClick={async () => { setBusy(true); try { await onTrust(pending!.target, d.hostKey!) } catch (e) { toastError(e) } finally { setBusy(false) } }}>
            {busy && <Loader2 className="animate-spin" />}Trust this key
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------ the form
const visible = (f: FieldSpec, values: Record<string, string>, spec: KindSpec) => {
  if (!f.showIf) return true
  const dep = spec.fields.find((x) => x.name === f.showIf!.field)
  return f.showIf.in.includes(values[f.showIf.field] ?? String(dep?.default ?? ''))
}

/**
 * Add or edit a target. `scope` decides the extras: project and organization targets can encrypt their snapshots (with an optional
 * passphrase); server backups encrypt the archive itself (Settings › Encryption).
 */
export function TargetDialog({ target, kinds, defaultKind = 's3', scope, api, onOpenChange, onDone, secretKeyConfigured = true, instanceAdmin = true }: {
  target: BackupTarget | 'new' | null
  kinds: KindSpec[] | undefined
  /** The kind a new target starts with. */ defaultKind?: string
  scope: 'project' | 'organization' | 'server'
  api: TargetsApi
  onOpenChange: (o: boolean) => void
  onDone: () => void
  secretKeyConfigured?: boolean
  instanceAdmin?: boolean
}) {
  const existing = target && target !== 'new' ? target : null
  const [kind, setKind] = useState(defaultKind)
  const [name, setName] = useState('')
  const [encrypt, setEncrypt] = useState(false)
  const [values, setValues] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!target) return
    if (existing) { setKind(existing.kind); setName(existing.name); setEncrypt(existing.encrypt); setValues(Object.fromEntries(Object.entries(existing.config).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]))) }
    else { setKind(defaultKind); setName(''); setEncrypt(false); setValues({}) }
  }, [target]) // eslint-disable-line react-hooks/exhaustive-deps
  const spec = kinds?.find((k) => k.kind === kind)
  const set = (k: string, v: string) => setValues((cur) => ({ ...cur, [k]: v }))
  const fields = spec ? spec.fields.filter((f) => visible(f, values, spec) && (!f.operatorOnly || instanceAdmin)) : []
  const encryptable = scope !== 'server' && kind !== 'separe'
  const submit = async () => {
    if (!spec) return
    const config: Record<string, unknown> = {}
    for (const f of [...fields, ...(encryptable && encrypt ? [{ name: 'passphrase', type: 'string', secret: true } as FieldSpec] : [])]) {
      const v = values[f.name]
      if (f.secret && (v === undefined || v === '')) continue // keep the stored secret
      if (f.type === 'boolean') config[f.name] = v === 'true'
      else if (v !== undefined && v !== '') config[f.name] = f.type === 'number' ? Number(v) : v
      else if (existing && existing.config[f.name] !== undefined) config[f.name] = null // cleared
    }
    if (!existing) for (const f of spec.fields) if (f.type === 'select' && config[f.name] === undefined && f.default !== undefined) config[f.name] = f.default
    setBusy(true)
    try {
      const extra = scope !== 'server' ? { encrypt: encryptable && encrypt } : {}
      if (existing) await api.update(existing.id, { name, config, ...extra })
      else await api.create({ name, kind, config, ...extra })
      toast.success(existing ? 'Target updated' : 'Target added', { description: 'Use “Test” to check the connection.' })
      onDone(); onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const p = scope === 'server' ? 'sbt' : 'tg'
  return (
    <Dialog open={!!target} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form className="space-y-5" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void submit() }} data-testid="target-form">
          <DialogHeader><DialogTitle>{existing ? `Edit ${existing.name}` : 'Add backup target'}</DialogTitle><DialogDescription>{spec?.description ?? (scope === 'server' ? 'Where server backups are stored.' : 'Where snapshots are stored.')}</DialogDescription></DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor={`${p}-name`}>Name</Label><Input id={`${p}-name`} required autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="offsite" {...noAutofill(false)} /></div>
            <div className="space-y-2"><Label htmlFor={`${p}-kind`}>Type</Label>
              <Select value={kind} onValueChange={(x) => { setKind(x); setValues({}) }} disabled={!!existing}><SelectTrigger id={`${p}-kind`} className="w-full" aria-label="Target type"><SelectValue placeholder="Type" /></SelectTrigger>
                <SelectContent>{kinds?.filter((k) => instanceAdmin || !k.operatorOnly || k.kind === 'local').map((k) => <SelectItem key={k.kind} value={k.kind}>{k.label}</SelectItem>)}</SelectContent></Select></div>
          </div>
          {!spec && existing && kinds ? (
            <Notice tone="bad">The {existing.kind} target kind no longer exists. Configure an rclone remote for this storage on the server (see the backup targets reference), add an rclone (advanced) target and delete this one.</Notice>
          ) : !spec ? <Skeleton className="h-40" /> : fields.map((f) => <FieldInput key={f.name} id={`${p}-${f.name}`} f={f} value={values[f.name]} onChange={(v) => set(f.name, v)}
            stored={existing?.secrets[f.name]} secretKeyConfigured={secretKeyConfigured} />)}
          {spec && encryptable && (
            <div className="space-y-2 rounded-lg border p-3">
              <label className="flex items-center gap-2 text-sm font-medium"><Switch checked={encrypt} onCheckedChange={setEncrypt} />Encrypt snapshots (AES-256-GCM)</label>
              <p className="text-xs text-muted-foreground">Everything is encrypted before it leaves the server, with SEPARE_SECRET_KEY or the passphrase below. Without the key the backups cannot be read.</p>
              {encrypt && <Input type="password" aria-label="Passphrase" value={values.passphrase ?? ''} onChange={(e) => set('passphrase', e.target.value)} {...noAutofill(true)}
                placeholder={existing?.secrets.passphrase?.set ? 'Passphrase stored (leave empty to keep)' : 'Optional passphrase (default: SEPARE_SECRET_KEY)'} />}
            </div>
          )}
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || !name || !spec}>{busy && <Loader2 className="animate-spin" />}{existing ? 'Save target' : 'Add target'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function FieldInput({ id, f, value, onChange, stored, secretKeyConfigured }: { id: string; f: FieldSpec; value: string | undefined; onChange: (v: string) => void; stored?: { set: boolean; source?: string; env?: string }; secretKeyConfigured: boolean }) {
  const current = value ?? (f.default !== undefined ? String(f.default) : '')
  const warning = f.warn && f.warn.in.includes(current) ? f.warn.message : null
  const placeholder = f.secret && stored?.set ? (stored.source === 'env' ? `env:${stored.env} (leave empty to keep)` : '•••••••• stored encrypted (leave empty to keep)') : f.placeholder
  const required = !!f.required && !(f.secret && stored?.set)
  return (
    <div className="space-y-1.5">
      {f.type === 'boolean'
        ? <label className="flex items-center gap-2 text-sm font-medium"><Switch id={id} checked={value === 'true'} onCheckedChange={(v) => onChange(String(v))} />{f.label}</label>
        : <Label htmlFor={id}>{f.label}{f.required && <span className="text-destructive" aria-hidden="true"> *</span>}</Label>}
      {f.type === 'select' ? (
        <Select value={current || f.options![0]} onValueChange={onChange}>
          <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>{f.options!.map((o) => <SelectItem key={o} value={o}>{f.optionLabels?.[o] ?? o}</SelectItem>)}</SelectContent>
        </Select>
      ) : f.type === 'text' ? (
        <Textarea id={id} rows={5} className="max-h-48 font-mono text-xs" value={value ?? ''} onChange={(e) => onChange(e.target.value)} required={required} placeholder={placeholder} {...noAutofill(!!f.secret)} />
      ) : f.type !== 'boolean' && (
        <Input id={id} type={f.secret ? 'password' : f.type === 'number' ? 'number' : 'text'} className={f.secret ? 'font-mono' : undefined} value={value ?? ''} onChange={(e) => onChange(e.target.value)}
          required={required} placeholder={placeholder} {...noAutofill(!!f.secret)} />
      )}
      {warning && <Alert variant="destructive" className="py-2"><TriangleAlert /><AlertTitle className="text-xs">Not encrypted</AlertTitle><AlertDescription className="text-xs">{warning}</AlertDescription></Alert>}
      {f.help && <p className="text-xs text-muted-foreground">{f.help}{f.secret && !secretKeyConfigured ? ' Only env: references work until SEPARE_SECRET_KEY is set.' : ''}</p>}
    </div>
  )
}

/** Shown above the list when SEPARE_SECRET_KEY is missing (credentials cannot be stored). */
export function SecretKeyMissing() {
  return <Alert><ShieldAlert /><AlertTitle>SEPARE_SECRET_KEY is not set</AlertTitle><AlertDescription>Credentials cannot be stored. Reference environment variables instead, e.g. <code className="text-xs">env:AWS_SECRET_ACCESS_KEY</code>, or set the key on the server.</AlertDescription></Alert>
}
