// audio-field: an accessible audio player for the audio field and the media library. Play/pause, a seek slider (with
// the time as aria-valuetext), back 10 s / forward 30 s, playback speed and the elapsed and total time. Keyboard, when
// focus is inside the player: Space or K play/pause, ← → 5 s, J L 10 s, Home and End. Recordings without a duration in
// their header (some WebM files) report Infinity until the end; `duration` (the server's or the value's) fills in.
// TES-457: with `captions` (a transcript's timed lines) a Captions toggle shows the line being spoken under the controls.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Captions, Gauge, Pause, Play, RotateCcw, RotateCw, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Slider } from '@/components/ui/slider'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const SPEEDS = [0.75, 1, 1.25, 1.5, 2]

import { clock } from '@/fields/summaries' // TES-472: shared with the audio field's summary
export { clock }
const spoken = (s: number) => {
  const t = Math.floor(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60
  return [h && `${h} hour${h === 1 ? '' : 's'}`, m && `${m} minute${m === 1 ? '' : 's'}`, `${sec} second${sec === 1 ? '' : 's'}`].filter(Boolean).join(' ')
}

export interface AudioPlayerProps {
  src: string
  /** What is playing, for the labels ("Play Episode 12"). */
  title: string
  /** Seconds, when the file's header or the value knows it. */
  duration?: number
  audioRef?: RefObject<HTMLAudioElement | null>
  /** Called once the browser has read the file's metadata. */
  onMeta?: (el: HTMLAudioElement) => void
  /** TES-457: timed lines (seconds) to show as captions; the toggle appears when there are any. */
  captions?: { start: number; end: number; text: string }[]
  className?: string
}

export function AudioPlayer({ src, title, duration: known, audioRef, onMeta, captions, className }: AudioPlayerProps) {
  const own = useRef<HTMLAudioElement>(null)
  const ref = audioRef ?? own
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [length, setLength] = useState<number | undefined>(known)
  const [speed, setSpeed] = useState(1)
  const [failed, setFailed] = useState(false)
  const [scrub, setScrub] = useState<number | null>(null)
  const [cc, setCc] = useState(true)

  useEffect(() => { setFailed(false); setTime(0); setPlaying(false) }, [src])
  useEffect(() => { if (!Number.isFinite(ref.current?.duration ?? NaN)) setLength(known) }, [known]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ref.current) ref.current.playbackRate = speed }, [speed, ref])

  const el = () => ref.current
  const toggle = () => {
    const a = el()
    if (!a || failed) return
    if (a.paused) a.play().catch(() => setFailed(true))
    else a.pause()
  }
  const seek = (to: number) => {
    const a = el()
    if (!a) return
    const max = length ?? (Number.isFinite(a.duration) ? a.duration : undefined)
    const t = Math.max(0, max !== undefined ? Math.min(max, to) : to)
    a.currentTime = t
    setTime(t)
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const target = e.target as HTMLElement
    const onSlider = target.getAttribute('role') === 'slider'
    const onButton = target.tagName === 'BUTTON'
    const k = e.key
    if ((k === ' ' && !onButton) || k === 'k' || k === 'K') { e.preventDefault(); toggle(); return }
    if (onSlider) return // the slider moves itself with the arrows, Home and End
    const now = el()?.currentTime ?? 0
    const jump: Record<string, number> = { ArrowLeft: -5, ArrowRight: 5, j: -10, J: -10, l: 10, L: 10 }
    if (k in jump) { e.preventDefault(); seek(now + jump[k]); return }
    if (k === 'Home') { e.preventDefault(); seek(0) }
    if (k === 'End' && length !== undefined) { e.preventDefault(); seek(length) }
  }

  const shown = scrub ?? time
  const max = length && length > 0 ? length : 0
  const line = captions?.length && cc ? captions.find((c) => shown >= c.start && shown < (c.end > c.start ? c.end : c.start + Math.max(1.5, c.text.length / 15)))?.text ?? '' : null
  return (
    <div role="group" aria-label={`Audio player: ${title}`} onKeyDown={onKey} data-testid="audio-player"
      className={cn('flex flex-col gap-2 rounded-lg border bg-card p-3', className)}>
      <audio ref={ref} src={src} preload="metadata" className="hidden"
        onLoadedMetadata={(e) => { const a = e.currentTarget; a.playbackRate = speed; if (Number.isFinite(a.duration) && a.duration > 0) setLength(a.duration); setFailed(false); onMeta?.(a) }}
        onDurationChange={(e) => { const d = e.currentTarget.duration; if (Number.isFinite(d) && d > 0) setLength(d) }}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        onError={() => { setFailed(true); setPlaying(false) }} />
      <div className="flex min-w-0 items-center gap-2">
        <Button type="button" size="icon" className="shrink-0 rounded-full" onClick={toggle} disabled={failed || !src}
          aria-label={playing ? `Pause ${title}` : `Play ${title}`} aria-pressed={playing} data-testid="audio-play">
          {playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}
        </Button>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Slider min={0} max={max || 1} step={0.1} value={[Math.min(shown, max || 1)]} disabled={failed || !max}
            thumbLabel="Seek" thumbValueText={`${spoken(shown)} of ${max ? spoken(max) : 'unknown length'}`}
            onValueChange={([v]) => setScrub(v)} onValueCommit={([v]) => { setScrub(null); seek(v) }} />
          <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums" aria-hidden>
            <span data-testid="audio-time">{clock(shown)}</span>
            <span data-testid="audio-duration">{clock(length)}</span>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <IconButton label="Back 10 seconds" onClick={() => seek((el()?.currentTime ?? 0) - 10)} disabled={failed}><RotateCcw /></IconButton>
        <IconButton label="Forward 30 seconds" onClick={() => seek((el()?.currentTime ?? 0) + 30)} disabled={failed}><RotateCw /></IconButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="ghost" className="h-8 gap-1 px-2 tabular-nums" aria-label={`Playback speed: ${speed}×`} disabled={failed}><Gauge />{speed}×</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>Playback speed</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={String(speed)} onValueChange={(v) => setSpeed(Number(v))}>
              {SPEEDS.map((s) => <DropdownMenuRadioItem key={s} value={String(s)}>{s}×</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {captions?.length ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" size="icon-sm" variant={cc ? 'secondary' : 'ghost'} aria-label="Captions" aria-pressed={cc} onClick={() => setCc((x) => !x)} data-testid="audio-captions-toggle"><Captions /></Button>
            </TooltipTrigger>
            <TooltipContent>{cc ? 'Hide captions' : 'Show captions'}</TooltipContent>
          </Tooltip>
        ) : null}
        <span className="sr-only" aria-live="polite">{playing ? 'Playing' : time > 0 ? 'Paused' : ''}</span>
      </div>
      {line !== null && (
        <p className="min-h-10 rounded-md bg-foreground/85 px-3 py-2 text-center text-sm leading-snug text-background" data-testid="audio-caption">
          {line || <span className="opacity-60">{playing ? '…' : 'Captions appear here while it plays'}</span>}
        </p>
      )}
      {failed && (
        <p role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
          <TriangleAlert className="mt-px size-3.5 shrink-0" />
          <span>This browser cannot play this file. It is saved; the website plays it with its own player, or download it to listen.</span>
        </p>
      )}
    </div>
  )
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label={label} onClick={onClick} disabled={disabled}>{children}</Button></TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
