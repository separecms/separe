// TES-430: Server admin › Backups › Settings: frequency (presets, no raw cron), retention with a preview of the next prune,
// media and compression, encryption (passphrase generated and shown once, or typed), failure emails, the disk warning
// and the targets (server disk, S3, rclone, another directory) with a connection test.
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound, Loader2, Plus, ShieldAlert, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { backupsApi, COMPRESSION_LABEL, FREQUENCY_LABEL, WEEKDAYS, type BackupsView, type CompressionChoice, type Frequency, type S3Media, type ServerRetention, type ServerTarget } from '@/lib/backups'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CopyButton, ErrorState } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { Section } from '@/screens/identity/Shell'
import { cn } from '@/lib/utils'
import { toastError, useBackupsView } from './BackupsPanel'
import { useStepUpRetry, type StepUpProof } from '@/components/identity/StepUp' // TES-537
import { TargetCards, TargetDialog, describeTarget, type TargetsApi } from '@/components/dataops/BackupTargets'
import { formatBytes } from '@/lib/format'
import { SaveBar } from '@/components/app/SaveBar'
import { DATE_LOCALE } from '@/lib/time'

interface Form {
  frequency: Frequency; time: string; weekday: number
  keepLast: string; keepDaily: string; keepWeekly: string; keepMonthly: string
  media: boolean; s3Media: S3Media; compression: CompressionChoice; projectCompression: CompressionChoice
  includeSecretKey: boolean; notify: boolean; diskWarnPercent: string
}
const toForm = (v: BackupsView): Form => ({
  frequency: v.settings.frequency, time: v.settings.time, weekday: v.settings.weekday,
  keepLast: String(v.settings.retention.keepLast), keepDaily: String(v.settings.retention.keepDaily ?? ''), keepWeekly: String(v.settings.retention.keepWeekly ?? ''), keepMonthly: String(v.settings.retention.keepMonthly ?? ''),
  media: v.settings.media, s3Media: v.settings.s3Media, compression: v.settings.compression, projectCompression: v.settings.projectCompression,
  includeSecretKey: v.settings.includeSecretKey, notify: v.settings.notify, diskWarnPercent: String(v.settings.diskWarnPercent),
})
const num = (s: string) => (s.trim() === '' ? undefined : Number(s))
const retentionOf = (f: Form): ServerRetention => ({ keepLast: Number(f.keepLast) || 0, ...(num(f.keepDaily) ? { keepDaily: num(f.keepDaily) } : {}), ...(num(f.keepWeekly) ? { keepWeekly: num(f.keepWeekly) } : {}), ...(num(f.keepMonthly) ? { keepMonthly: num(f.keepMonthly) } : {}) })

export function BackupsSettingsPage() {
  const q = useBackupsView()
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-48 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div>
  return (
    <div className="space-y-6">
      <SettingsForm v={q.data} />
      <EncryptionCard v={q.data} />
      <TargetsCard v={q.data} />
    </div>
  )
}

function SettingsForm({ v }: { v: BackupsView }) {
  const qc = useQueryClient()
  const [f, setF] = useState<Form>(() => toForm(v))
  const [busy, setBusy] = useState(false)
  const initial = useMemo(() => JSON.stringify(toForm(v)), [v])
  const dirty = JSON.stringify(f) !== initial
  const set = <K extends keyof Form>(k: K, val: Form[K]) => setF((cur) => ({ ...cur, [k]: val }))
  const retention = retentionOf(f)
  const retentionKey = JSON.stringify(retention)
  const [debounced, setDebounced] = useState(retentionKey)
  useEffect(() => { const t = setTimeout(() => setDebounced(retentionKey), 300); return () => clearTimeout(t) }, [retentionKey])
  const validKeepLast = Number.isInteger(retention.keepLast) && retention.keepLast >= 1 && retention.keepLast <= 1000
  const preview = useQuery({ queryKey: ['backups', 'preview', debounced], queryFn: () => backupsApi.preview(JSON.parse(debounced)), enabled: validKeepLast, placeholderData: (p) => p })
  const save = async () => {
    setBusy(true)
    try {
      await backupsApi.settings({ frequency: f.frequency, time: f.time, weekday: f.weekday, retention, media: f.media, s3Media: f.s3Media, compression: f.compression, projectCompression: f.projectCompression, notify: f.notify, diskWarnPercent: Number(f.diskWarnPercent) })
      await qc.invalidateQueries({ queryKey: ['backups'] })
      toast.success('Backup settings saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const s3 = v.environment.media === 's3'
  return (
    <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); void save() }} data-testid="backups-settings-form">
      <Section title="Schedule" description={`Times are UTC. ${v.nextRunAt && !dirty ? `Next run: ${new Date(v.nextRunAt).toLocaleString(DATE_LOCALE, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC.` : ''}`}>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-2"><Label htmlFor="bk-frequency">Frequency</Label>
            <Select value={f.frequency} onValueChange={(x) => set('frequency', x as Frequency)}><SelectTrigger id="bk-frequency" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(FREQUENCY_LABEL) as Frequency[]).map((k) => <SelectItem key={k} value={k}>{FREQUENCY_LABEL[k]}</SelectItem>)}</SelectContent></Select></div>
          {f.frequency !== 'off' && (
            <div className="space-y-2"><Label htmlFor="bk-time">{f.frequency === 'hourly' ? 'Minute (from this time)' : f.frequency === 'daily' || f.frequency === 'weekly' ? 'Time of day' : 'First run at'}</Label>
              <Input id="bk-time" type="time" required value={f.time} onChange={(e) => set('time', e.target.value)} /></div>
          )}
          {f.frequency === 'weekly' && (
            <div className="space-y-2"><Label htmlFor="bk-weekday">Day</Label>
              <Select value={String(f.weekday)} onValueChange={(x) => set('weekday', Number(x))}><SelectTrigger id="bk-weekday" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{WEEKDAYS.map((d, i) => <SelectItem key={d} value={String(i)}>{d}</SelectItem>)}</SelectContent></Select></div>
          )}
        </div>
      </Section>

      <Section title="Retention" description="After each backup, older archives beyond these rules are deleted from every target.">
        <div className="grid gap-4 sm:grid-cols-4">
          {([['keepLast', 'Keep the last', 'backups'], ['keepDaily', 'Also one a day for', 'days'], ['keepWeekly', 'One a week for', 'weeks'], ['keepMonthly', 'One a month for', 'months']] as const).map(([k, label, unit]) => (
            <div key={k} className="space-y-2">
              <Label htmlFor={`bk-${k}`}>{label}</Label>
              <div className="flex items-center gap-2"><Input id={`bk-${k}`} type="number" inputMode="numeric" min={k === 'keepLast' ? 1 : 0} max={1000} required={k === 'keepLast'} value={f[k]} onChange={(e) => set(k, e.target.value)} className="w-24" aria-describedby="bk-retention-preview" /><span className="text-sm text-muted-foreground">{unit}</span></div>
            </div>
          ))}
        </div>
        <p id="bk-retention-preview" className="mt-4 text-sm text-muted-foreground" role="status" data-testid="retention-preview">
          {!validKeepLast ? <span className="text-destructive">Keep at least 1 backup (at most 1000).</span>
            : preview.data ? `With the next backup this keeps ${preview.data.keep.length} archive${preview.data.keep.length === 1 ? '' : 's'}${preview.data.remove.length ? ` and deletes ${preview.data.remove.length} (frees ${formatBytes(preview.data.freesBytes)})` : ' and deletes none'}.` : 'Checking…'}
        </p>
      </Section>

      <Section title="Content" description="What goes into each archive. Databases, settings and the configuration are always in.">
        <div className="space-y-4">
          <SwitchRow id="bk-media" label="Include media" checked={f.media} onChange={(x) => set('media', x)}
            help={s3 ? 'Media are in S3. A list of the objects is fast, but the files stay only in the bucket; a full copy puts the files themselves in the archive.' : 'Off: databases, settings and the secret only (fast, small). On: also every uploaded file.'} />
          {s3 && f.media && (
            <div className="space-y-2 pl-12"><Label htmlFor="bk-s3">S3 media</Label>
              <Select value={f.s3Media} onValueChange={(x) => set('s3Media', x as Form['s3Media'])}><SelectTrigger id="bk-s3" className="w-full sm:w-72"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="auto">Automatic</SelectItem><SelectItem value="manifest">A list of the objects</SelectItem><SelectItem value="copy">A full copy of the files</SelectItem></SelectContent></Select>
              <p className="text-xs text-muted-foreground" data-testid="s3-media-help">
                Automatic makes a full copy when the bucket is on this server and a list when it is elsewhere. The bucket is {v.environment.s3Local ? 'on this server' : 'elsewhere'}{f.s3Media === 'auto' && v.environment.s3MediaInUse ? `, so backups make ${v.environment.s3MediaInUse === 'copy' ? 'a full copy' : 'a list'}` : ''}.
              </p></div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor="bk-compression">Compression</Label>
              <Select value={f.compression} onValueChange={(x) => set('compression', x as CompressionChoice)}><SelectTrigger id="bk-compression" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(COMPRESSION_LABEL) as CompressionChoice[]).filter((c) => c !== 'zstd' || v.environment.zstd).map((c) => <SelectItem key={c} value={c}>{COMPRESSION_LABEL[c]}</SelectItem>)}</SelectContent></Select>
              <p className="text-xs text-muted-foreground">Databases and JSON are compressed; images, video and archives are stored as they are. In use: {v.environment.compressionInUse}.</p></div>
            <div className="space-y-2"><Label htmlFor="bk-pcompression">Project snapshots</Label>
              <Select value={f.projectCompression} onValueChange={(x) => set('projectCompression', x as CompressionChoice)}><SelectTrigger id="bk-pcompression" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(COMPRESSION_LABEL) as CompressionChoice[]).filter((c) => c !== 'zstd' || v.environment.zstd).map((c) => <SelectItem key={c} value={c}>{COMPRESSION_LABEL[c]}</SelectItem>)}</SelectContent></Select>
              <p className="text-xs text-muted-foreground">The documents of every project snapshot. Copies to another server always use gzip.</p></div>
          </div>
        </div>
      </Section>

      <Section title="Alerts" description="When something needs attention.">
        <div className="space-y-4">
          <SwitchRow id="bk-notify" label="Email instance admins when a backup fails" checked={f.notify} onChange={(x) => set('notify', x)} help="Once per failing streak: nothing more is sent until a backup succeeds again." />
          <div className="space-y-2"><Label htmlFor="bk-disk">Warn when the backup disk has less free space than</Label>
            <div className="flex items-center gap-2"><Input id="bk-disk" type="number" min={0} max={90} value={f.diskWarnPercent} onChange={(e) => set('diskWarnPercent', e.target.value)} className="w-24" /><span className="text-sm text-muted-foreground">%{v.disk.freePercent !== null ? ` (now ${v.disk.freePercent}% free)` : ''}</span></div></div>
        </div>
      </Section>

      <SaveBar dirty={dirty} saving={busy} disabled={!validKeepLast} onReset={() => setF(toForm(v))} saveTestId="backups-save" className="-mx-4 px-4 sm:mx-0 sm:rounded-xl sm:border" />
    </form>
  )
}

function SwitchRow({ id, label, help, checked, onChange, disabled }: { id: string; label: string; help?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className={cn('flex items-start gap-3', disabled && 'opacity-60')}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} className="mt-0.5" aria-describedby={help ? `${id}-help` : undefined} />
      <div className="min-w-0 space-y-0.5"><Label htmlFor={id} className="font-medium">{label}</Label>{help && <p id={`${id}-help`} className="text-sm text-muted-foreground">{help}</p>}</div>
    </div>
  )
}

function EncryptionCard({ v }: { v: BackupsView }) {
  const qc = useQueryClient()
  const stepUp = useStepUpRetry() // TES-537: encryption and the secret key are a person's decision
  const [shown, setShown] = useState<string | null>(null)
  const [setting, setSetting] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const s = v.settings
  const apply = async (body: Record<string, unknown>, msg: string) => {
    setBusy(true)
    try {
      const r = await stepUp.run({ action: 'backups', title: 'Change backup encryption?', description: 'It decides whether archives carry the secret key, and how they are protected.', confirmLabel: 'Save' }, (proof) => backupsApi.settings({ ...body, ...proof }))
      if (!r) return false
      if (r.passphrase) setShown(r.passphrase)
      await qc.invalidateQueries({ queryKey: ['backups'] })
      toast.success(msg)
      return true
    } catch (e) { toastError(e); return false } finally { setBusy(false) }
  }
  const turnOn = async () => (s.passphrase.set ? apply({ encrypt: true }, 'Encryption on') : apply({ encrypt: true, encryption: { generate: true } }, 'Encryption on'))
  const turnOff = async () => {
    if (!(await confirmDialog({ title: 'Turn encryption off?', description: 'New archives are plain files, and they no longer contain the secret key. Existing archives stay encrypted.', confirmLabel: 'Turn off' }))) return
    await apply({ encrypt: false }, 'Encryption off')
  }
  const envLocked = s.passphrase.source === 'env'
  return (
    <Section title={<span className="flex items-center gap-2">{s.encrypt ? <ShieldCheck className="size-4 text-emerald-600" /> : <ShieldAlert className="size-4 text-amber-600" />}Encryption</span>}
      description="AES-256-GCM over the whole archive, after compression, with a key from the passphrase. Restoring needs the passphrase: without it nobody can read the archive, you included."
      actions={s.encrypt ? <Button variant="outline" size="sm" onClick={turnOff} disabled={busy}>Turn off</Button> : <Button size="sm" onClick={turnOn} disabled={busy} data-testid="encryption-on">{busy ? <Loader2 className="animate-spin" /> : <ShieldCheck />}Turn on</Button>}>
      <div className="space-y-4">
        {!s.encrypt && (
          <Alert><ShieldAlert /><AlertTitle>Archives are not encrypted and do not contain the secret key</AlertTitle>
            <AlertDescription>The secret key unlocks stored credentials and two-factor secrets. Without it in the backup, keep SEPARE_SECRET_KEY somewhere safe yourself, or a restore on a new server loses them.</AlertDescription></Alert>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <div className="flex min-w-0 items-center gap-2 text-sm"><KeyRound className="size-4 shrink-0 text-muted-foreground" />
            <span>{envLocked ? 'Passphrase from SEPARE_BACKUP_PASSPHRASE' : s.passphrase.set ? 'Passphrase stored (sealed with the server key)' : 'No passphrase yet'}</span>
            {s.encrypt && s.passphrase.readable === false && <Badge variant="destructive">cannot be read</Badge>}
          </div>
          {!envLocked && <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => apply({ encryption: { generate: true } }, 'New passphrase generated')}>Generate new</Button>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setSetting(true)}>Set my own…</Button>
          </div>}
        </div>
        <SwitchRow id="bk-secretkey" label="Include the secret key" checked={s.includeSecretKey && s.encrypt} disabled={!s.encrypt || busy} onChange={(x) => void apply({ includeSecretKey: x }, x ? 'The secret key goes into new archives' : 'The secret key stays out of new archives')}
          help="Only in encrypted archives. Downloading an archive that contains it asks for your password." />
      </div>
      <Dialog open={!!shown} onOpenChange={(o) => !o && setShown(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Save the backup passphrase now</DialogTitle><DialogDescription>It is shown once. Keep it in a password manager, away from the server: restoring an archive needs it.</DialogDescription></DialogHeader>
          <div className="flex items-center gap-2"><code className="min-w-0 flex-1 rounded-md border bg-muted px-3 py-2 font-mono text-sm break-all" data-testid="generated-passphrase">{shown}</code>{shown && <CopyButton text={shown} label="Copy" />}</div>
          <DialogFooter><Button onClick={() => setShown(null)}>I saved it</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={setting} onOpenChange={(o) => { if (!o) setTyped(''); setSetting(o) }}>
        <DialogContent className="sm:max-w-md">
          <form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); if (await apply({ encryption: { passphrase: typed } }, 'Passphrase saved')) { setTyped(''); setSetting(false) } }}>
            <DialogHeader><DialogTitle>Set the backup passphrase</DialogTitle><DialogDescription>At least 12 characters. New archives use it; older ones keep the passphrase they were made with.</DialogDescription></DialogHeader>
            <div className="space-y-2"><Label htmlFor="bk-pass">Passphrase</Label><Input id="bk-pass" type="password" autoComplete="new-password" minLength={12} required autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} /></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => setSetting(false)}>Cancel</Button><Button disabled={busy || typed.length < 12}>{busy && <Loader2 className="animate-spin" />}Save passphrase</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {stepUp.dialog}
    </Section>
  )
}

// TES-442: the target list and form are shared with project snapshots (components/dataops/BackupTargets.tsx).
function TargetsCard({ v }: { v: BackupsView }) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState<ServerTarget | 'new' | null>(null)
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['backups'] }) }
  // TES-537: where the server's archives go is a person's decision: creating or changing a target asks "Confirm it's you".
  const stepUp = useStepUpRetry()
  const confirmed = async <T,>(title: string, fn: (proof: StepUpProof) => Promise<T>): Promise<T> => {
    const r = await stepUp.run({ action: 'backups', title, description: 'Backups of the whole server go there.', confirmLabel: 'Save' }, fn)
    if (r === undefined) throw new Error('Not saved: the change was not confirmed')
    return r
  }
  const api: TargetsApi = useMemo(() => ({
    create: (body: Record<string, unknown>) => confirmed('Add this backup target?', (proof) => backupsApi.createTarget({ ...body, ...proof })),
    update: (id: string, body: Record<string, unknown>) => confirmed('Change this backup target?', (proof) => backupsApi.updateTarget(id, { ...body, ...proof })),
    remove: backupsApi.deleteTarget, test: backupsApi.testTarget }), [])
  const toggle = async (t: ServerTarget, on: boolean) => { try { await confirmed(on ? 'Turn this target on?' : 'Turn this target off?', (proof) => backupsApi.updateTarget(t.id, { enabled: on, ...proof })); refresh() } catch (e) { toastError(e) } }
  return (
    <Section title="Targets" description="Every backup goes to each target that is on. Keep at least one off the server: a lost disk loses the archives on it."
      actions={<Button variant="outline" size="sm" onClick={() => setEditing('new')}><Plus />Add target</Button>}>
      <TargetCards targets={v.targets} api={api} onChanged={refresh} onEdit={(t) => setEditing(t as ServerTarget)}
        describe={(t) => describeTarget(t, v.environment.backupDir)}
        toggle={(t) => ({ checked: (t as ServerTarget).enabled, onChange: (on) => void toggle(t as ServerTarget, on) })}
        removeDescription="Archives already stored on it are not deleted; new backups stop going there." />
      <TargetDialog target={editing} kinds={v.kinds} scope="server" api={api} onOpenChange={(o) => !o && setEditing(null)} onDone={refresh} />
      {stepUp.dialog}
    </Section>
  )
}
