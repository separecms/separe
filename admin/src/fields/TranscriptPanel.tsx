// TES-457: the transcript of an audio or uploaded video field. Transcribe sends the file to the project's AI provider
// when it can transcribe (OpenAI and OpenAI-compatible /audio/transcriptions; Anthropic cannot) and puts the result into
// the field's `transcript` ({ text, lang, segments: [{ start, end, text }] }), where it is edited like any other value:
// the timed lines are the captions (and the text is built from them); a transcript without lines edits its text. It is
// saved with the document, indexed by search and served as WebVTT for <track> elements.
import { useMemo, useState, type RefObject } from 'react'
import { Captions, Copy, Link2, Loader2, MoreHorizontal, Play, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, describeError } from '@/lib/api'
import { useAgentStatus } from '@/lib/agent'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { confirmDialog } from '@/components/app/confirm'
import { clock } from './summaries'
import { useForm } from './context'
import { useProject } from '@/lib/project'
import { ActionError, copy } from '@/components/app/common'

export interface TranscriptSegment { _key?: string; start: number; end: number; text: string }
export interface Transcript { _type?: 'audioTranscript'; text?: string; lang?: string; segments?: TranscriptSegment[] }

/** "1:05", "1:02:03.5" or "75" → seconds; undefined when it is not a time. */
function parseClock(raw: string): number | undefined {
  const s = raw.trim()
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s)
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s)
  if (!m) return undefined
  const h = Number(m[1] ?? 0), min = Number(m[2]), sec = Number(m[3])
  return min < 60 && sec < 60 ? h * 3600 + min * 60 + sec : undefined
}
/** 75.4 → "1:15.4" (tenths kept: captions are short). */
const stamp = (s: number) => { const tenth = Math.round((s % 1) * 10); return tenth ? `${clock(Math.floor(s))}.${tenth}` : clock(s) }
const newKey = () => Math.random().toString(36).slice(2, 10)
const joined = (segs: TranscriptSegment[]) => segs.map((s) => s.text.trim()).filter(Boolean).join(' ')
const PAGE = 25

interface Props {
  /** The field's id (for labels). */
  id: string
  /** The field's path in the document (for the WebVTT link). */
  path: string
  /** The file asset to transcribe. */
  assetRef: string
  value: Transcript | undefined
  onChange: (t: Transcript | undefined) => void
  readOnly?: boolean
  /** The player, to seek to a line and add a line at its time. */
  player?: RefObject<HTMLMediaElement | null>
  kind: 'audio' | 'video'
}

export function TranscriptPanel({ id, path, assetRef, value, onChange, readOnly, player, kind }: Props) {
  const f = useForm()
  const project = useProject()
  const status = useAgentStatus(f.papi, f.pid)
  const tr = status.data?.transcribe
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [all, setAll] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const segments = useMemo(() => (Array.isArray(value?.segments) ? value!.segments : []), [value])
  const has = !!value && (segments.length > 0 || !!value.text?.trim())
  const dataset = f.ds
  const privateDs = !!status.data?.mediaBlockedDatasets?.includes(dataset)

  const transcribe = async () => {
    if (has && !(await confirmDialog({ title: 'Replace the transcript?', description: 'Transcribe again and replace the transcript, with your edits, by a new one. This uses AI budget.', confirmLabel: 'Replace' }))) return
    setBusy(true); setError(null)
    try {
      const r = await api<{ transcript: Transcript; parts: number; costUsd: number | null; model: string }>(`${f.papi.base}/assets/${encodeURIComponent(dataset)}/${encodeURIComponent(assetRef)}/transcribe`, { body: value?.lang ? { lang: value.lang } : {} })
      onChange(r.transcript)
      toast.success('Transcript ready', { description: `${r.transcript.segments?.length ?? 0} lines from ${r.model}${r.parts > 1 ? ` (${r.parts} parts)` : ''}. Edit it here; it is saved with the document.` })
    } catch (e) {
      const d = describeError(e)
      setError(e)
      toast.error(d.title, { description: d.description })
    } finally { setBusy(false) }
  }

  const setSegments = (next: TranscriptSegment[]) => onChange({ ...(value ?? {}), _type: 'audioTranscript', segments: next, text: joined(next) })
  const update = (i: number, p: Partial<TranscriptSegment>) => setSegments(segments.map((s, j) => (j === i ? { ...s, ...p } : s)))
  const add = () => {
    const at = Math.round((player?.current?.currentTime ?? (segments.at(-1)?.end ?? 0)) * 10) / 10
    const next = [...segments, { _key: newKey(), start: at, end: Math.round((at + 3) * 10) / 10, text: '' }].sort((a, b) => a.start - b.start)
    setSegments(next)
    setAll(true)
  }
  const seek = (t: number) => { const p = player?.current; if (p) { p.currentTime = t; void p.play().catch(() => {}) } }
  const vttUrl = `${window.location.origin}${f.papi.base}/transcripts/${encodeURIComponent(dataset)}/${encodeURIComponent(String(f.doc?._id ?? '').replace(/^drafts\./, ''))}.vtt?field=${encodeURIComponent(path)}`
  const shown = all ? segments : segments.slice(0, PAGE)

  // The server's hint names settings and API routes: only for the people who can act on it.
  const mayFix = project.can('admin')
  const canTranscribe = !!tr?.canUse && !readOnly && !privateDs
  const why = readOnly ? null
    : status.isLoading ? null
    : privateDs ? { title: 'Not sent from a private dataset', description: 'This dataset is private, so its files are not sent to the AI provider. A project admin allows it in Settings › AI › Advanced.' }
    : tr && !tr.canUse ? { title: tr.reason === 'transcription_unavailable' ? 'Transcription is not available' : 'AI is not available to you here', description: mayFix ? [tr.message, tr.hint].filter(Boolean).join('. ') : 'Ask a project admin to set it up.' }
    : !tr ? { title: 'Transcription is not available', description: 'This server does not report transcription.' } : null

  return (
    <section className="space-y-2.5 rounded-lg border p-3" data-testid={`${kind}-transcript`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
          Transcript
          <span className="text-xs font-normal text-muted-foreground">{has ? `${segments.length ? `${segments.length} timed line${segments.length === 1 ? '' : 's'}` : 'Text only'}${value?.lang ? ` · ${value.lang.toUpperCase()}` : ''}` : 'Captions and searchable text'}</span>
        </h4>
        <div className="flex items-center gap-1.5">
          {!readOnly && (has
            ? <Button type="button" size="sm" variant="outline" onClick={transcribe} disabled={!canTranscribe || busy} data-testid="transcribe-again">{busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}Transcribe again</Button>
            : <Button type="button" size="sm" onClick={transcribe} disabled={!canTranscribe || busy} data-testid="transcribe">{busy ? <Loader2 className="animate-spin" /> : <Sparkles />}{busy ? 'Transcribing…' : 'Transcribe'}</Button>)}
          {has && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label="More transcript actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => copy(value?.text ?? joined(segments), 'Transcript copied')}><Copy />Copy text</DropdownMenuItem>
                {f.doc?._id && <DropdownMenuItem onSelect={() => copy(vttUrl, 'WebVTT link copied')}><Link2 />Copy WebVTT link</DropdownMenuItem>}
                {!readOnly && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => onChange(undefined)}><Trash2 />Remove transcript</DropdownMenuItem></>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      {busy && <p className="text-xs text-muted-foreground" role="status">Sending the {kind} to {tr?.model ?? 'the AI provider'}. Long recordings take a minute or more.</p>}
      {!has && !busy && why && (
        <Alert data-testid="transcribe-unavailable"><Captions /><AlertTitle>{why.title}</AlertTitle>{why.description && <AlertDescription>{why.description}</AlertDescription>}</Alert>
      )}
      {!!error && !busy && <ActionError error={error} data-testid="transcribe-error" />}
      {!has && !busy && !why && <p className="text-sm text-muted-foreground">No transcript yet. Transcribe turns the speech into timed lines you can correct; websites show them as captions and search engines read them.</p>}

      {has && (
        <div className="space-y-3">
          <div className="grid gap-1.5 sm:max-w-40">
            <Label htmlFor={`${id}-tlang`}>Language</Label>
            <Input id={`${id}-tlang`} value={value?.lang ?? ''} readOnly={readOnly} placeholder="en" className="h-8" maxLength={16}
              onChange={(e) => { const lang = e.target.value.trim(); const { lang: _l, ...rest } = value ?? {}; onChange(lang ? { ...rest, lang } : rest) }} />
          </div>
          {segments.length === 0 ? (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-ttext`}>Text</Label>
              <Textarea id={`${id}-ttext`} rows={6} value={value?.text ?? ''} readOnly={readOnly} onChange={(e) => onChange({ ...(value ?? {}), _type: 'audioTranscript', text: e.target.value })} />
              {!readOnly && <div><Button type="button" size="sm" variant="outline" onClick={add}><Plus />Add a timed line</Button></div>}
            </div>
          ) : (
            <>
              <ol className="space-y-2" aria-label="Transcript lines">
                {shown.map((s, i) => {
                  const key = s._key ?? String(i)
                  const time = (which: 'start' | 'end') => {
                    const k = `${key}:${which}`
                    const draft = drafts[k] ?? stamp(s[which])
                    const bad = drafts[k] !== undefined && parseClock(drafts[k]) === undefined
                    return (
                      <Input aria-label={`Line ${i + 1} ${which}`} value={draft} readOnly={readOnly} inputMode="decimal" className="h-8 w-full tabular-nums" aria-invalid={bad || (which === 'end' && s.end < s.start) ? true : undefined}
                        onChange={(e) => { const t = e.target.value; setDrafts((d) => ({ ...d, [k]: t })); const v = parseClock(t); if (v !== undefined) update(i, { [which]: Math.round(v * 1000) / 1000 }) }}
                        onBlur={() => setDrafts(({ [k]: _x, ...d }) => d)} />
                    )
                  }
                  return (
                    <li key={key} className="grid grid-cols-[4.5rem_4.5rem_auto] gap-1.5 sm:grid-cols-[4.5rem_4.5rem_minmax(0,1fr)_auto] sm:items-center" data-testid="transcript-line">
                      {time('start')}
                      {time('end')}
                      <div className="flex items-center justify-end sm:order-last">
                        {player && <Button type="button" size="icon-sm" variant="ghost" aria-label={`Play from line ${i + 1}`} onClick={() => seek(s.start)}><Play /></Button>}
                        {!readOnly && <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove line ${i + 1}`} onClick={() => setSegments(segments.filter((_, j) => j !== i))}><Trash2 /></Button>}
                      </div>
                      <Input aria-label={`Line ${i + 1} text`} value={s.text} readOnly={readOnly} className="col-span-3 h-8 sm:col-span-1" onChange={(e) => update(i, { text: e.target.value })} />
                    </li>
                  )
                })}
              </ol>
              <div className="flex flex-wrap items-center gap-2">
                {segments.length > PAGE && <Button type="button" size="sm" variant="ghost" onClick={() => setAll((x) => !x)}>{all ? 'Show fewer lines' : `Show all ${segments.length} lines`}</Button>}
                {!readOnly && <Button type="button" size="sm" variant="outline" onClick={add}><Plus />Add line{player ? ' at current time' : ''}</Button>}
              </div>
            </>
          )}
          {kind === 'video' && f.doc?._id && <p className="text-xs text-muted-foreground">Websites add it as captions: <code className="break-all">{`<track kind="captions" src="…/transcripts/${dataset}/${String(f.doc._id).replace(/^drafts\./, '')}.vtt?field=${path}">`}</code></p>}
          <p className="text-xs text-muted-foreground">Saved with the document. Search finds the {kind} by what is said in it.</p>
        </div>
      )}
    </section>
  )
}

/** A line's end; a line without a length lasts as long as it takes to say (about 15 characters a second, at least 1.5 s). */
export const cueEnd = (s: { start: number; end: number; text: string }) => (s.end > s.start ? s.end : s.start + Math.max(1.5, s.text.length / 15))

/** The transcript's lines as captions for a player, or undefined. */
export function captionsOf(t: Transcript | undefined): TranscriptSegment[] | undefined {
  const s = Array.isArray(t?.segments) ? t!.segments.filter((x) => typeof x?.start === 'number' && typeof x?.text === 'string' && x.text.trim()) : []
  return s.length ? s : undefined
}

/** A WebVTT file of the lines (a blob URL for a <track> in the Studio's own video preview). */
export function vttOf(segs: TranscriptSegment[]): string {
  const t = (s: number) => { const ms = Math.max(0, Math.round(s * 1000)); const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), sec = Math.floor((ms % 60000) / 1000); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}` }
  return ['WEBVTT', '', ...segs.flatMap((s, i) => [String(i + 1), `${t(s.start)} --> ${t(cueEnd(s))}`, s.text.replace(/-->/g, '→').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\r\n?/g, '\n').replace(/\n\s*\n+/g, '\n'), ''])].join('\n')
}
