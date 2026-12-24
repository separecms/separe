// TES-1000: the microphone of the message box: the button, and what takes the message box's place while the person speaks
// (the live level, the time, Cancel and Done), while the words are written down, and when something went wrong.
import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Check, Loader2, Mic, MicOff, RotateCcw, X } from 'lucide-react'
import { Notice } from '@/components/app/Notice'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAuth } from '@/lib/auth'
import { clock } from '@/lib/craft'
import { useMediaQuery } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { LEVELS, type Voice, type VoiceWay } from './useVoice'

const NO_WAY: Record<Extract<VoiceWay, { kind: 'none' }>['why'], string> = {
  insecure: 'Browsers give out the microphone only on a secure address (https). Open the Studio on one to speak a message.',
  unsupported: 'This browser cannot record sound. Use a current version of Chrome, Edge, Firefox or Safari.',
  'no-model': 'This server has no model that turns speech into text, and this browser has no speech recognition of its own.',
}

export function VoiceButton({ voice, disabled }: { voice: Voice; disabled?: boolean }) {
  const { me } = useAuth()
  const { way } = voice
  if (way.kind === 'none') {
    // Off, but it says why: a button that is only grey cannot be asked.
    return (
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" className="opacity-50" aria-label="Speak a message: not available here" data-testid="voice-button" data-way="none"><MicOff /></Button>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" className="w-72 gap-3 text-sm" data-testid="voice-why" data-why={way.why}>
          <p>{NO_WAY[way.why]}</p>
          {way.why === 'no-model' && me?.user.isInstanceAdmin && <Button asChild size="sm" variant="outline"><Link to="/instance/ai">Open Server admin › AI</Link></Button>}
          {way.why === 'no-model' && !me?.user.isInstanceAdmin && <p className="text-muted-foreground">An instance admin can add one in Server admin › AI.</p>}
        </PopoverContent>
      </Popover>
    )
  }
  return (
    <Tooltip><TooltipTrigger asChild>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Speak a message" disabled={disabled} onClick={voice.start} data-testid="voice-button" data-way={way.kind}><Mic /></Button>
    </TooltipTrigger><TooltipContent>Speak a message</TooltipContent></Tooltip>
  )
}

/** In the message box's place from the click on the microphone until its words are there. */
export function VoiceBar({ voice, className }: { voice: Voice; className?: string }) {
  const { state } = voice
  const box = useRef<HTMLDivElement>(null)
  // The focus follows: to Done while recording, else to the first button (the message box it was in is away).
  useEffect(() => { box.current?.querySelector<HTMLButtonElement>('[data-voice-focus]')?.focus() }, [state.phase])
  if (state.phase === 'idle') return null
  if (state.phase === 'notice') {
    return (
      <Notice ref={box} tone="info" size="sm" title="Your browser turns speech into text" className={className} data-testid="voice-notice"
        actions={<><Button type="button" size="xs" variant="ghost" onClick={voice.cancel}>Not now</Button><Button type="button" size="xs" onClick={voice.acceptNotice} data-voice-focus="" data-testid="voice-notice-accept">Start speaking</Button></>}>
        This server has no model for it. The maker of your browser may process what you say on its own servers.
      </Notice>
    )
  }
  if (state.phase === 'problem') {
    const { problem } = state
    return (
      <Notice ref={box} tone="warn" size="sm" icon={MicOff} title={problem.title} className={className} data-testid="voice-problem"
        actions={<><Button type="button" size="xs" variant="ghost" onClick={voice.cancel} data-testid="voice-dismiss">Close</Button>
          <Button type="button" size="xs" variant="outline" onClick={problem.again ? voice.again : voice.start} data-voice-focus="" data-testid="voice-again"><RotateCcw />{problem.again ? 'Send it again' : 'Try again'}</Button></>}>
        {problem.text}
      </Notice>
    )
  }
  const recording = state.phase === 'recording'
  const label = recording ? 'Recording' : state.phase === 'asking' ? 'Allow the microphone in your browser' : 'Writing down what you said'
  return (
    <div ref={box} role="group" aria-label="Voice message" className={cn('flex min-w-0 items-center gap-3', className)} data-testid="voice-bar" data-phase={state.phase}>
      <span className="sr-only" role="status">{label}</span>
      <Button type="button" variant="ghost" size="sm" onClick={voice.cancel} title="Cancel (Esc)" data-testid="voice-cancel" {...(recording ? {} : { 'data-voice-focus': '' })}><X />Cancel</Button>
      {recording ? <>
        {state.words === undefined ? <Level levels={state.levels} /> : <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground [direction:rtl]"><bdi>{state.words || 'Listening…'}</bdi></p>}
        <Time seconds={state.seconds} max={voice.way.kind === 'none' ? 0 : voice.way.maxSeconds} />
        <Button type="button" size="sm" onClick={voice.done} data-voice-focus="" data-testid="voice-done"><Check />Done</Button>
      </> : <Working>{label}…</Working>}
    </div>
  )
}

const Working = ({ children }: { children: ReactNode }) => (
  <p className="flex min-w-0 flex-1 items-center gap-2 text-sm text-muted-foreground" aria-hidden><Loader2 className="size-4 shrink-0 animate-spin motion-reduce:animate-none" /><span className="truncate">{children}</span></p>
)

/** The time, and in the last half minute what is left of it. */
function Time({ seconds, max }: { seconds: number; max: number }) {
  const left = Math.ceil(max - seconds)
  return left <= 30
    ? <span className="shrink-0 text-xs text-amber-700 tabular-nums dark:text-amber-300" data-testid="voice-time">{clock(left)} left</span>
    : <span className="shrink-0 text-xs text-muted-foreground tabular-nums" data-testid="voice-time">{clock(seconds)}</span>
}

/** The voice as it was heard, the newest at the end; with reduced motion one bar that follows the level. */
function Level({ levels }: { levels: number[] }) {
  const still = useMediaQuery('(prefers-reduced-motion: reduce)')
  const now = levels.at(-1) ?? 0
  if (still) return <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden data-testid="voice-level"><div className="h-full rounded-full bg-brand" style={{ width: `${Math.round(now * 10) * 10}%` }} /></div>
  const bars = [...Array<number>(Math.max(0, LEVELS - levels.length)).fill(0), ...levels]
  return (
    <div className="flex h-8 min-w-0 flex-1 items-center justify-end gap-[3px] overflow-hidden" aria-hidden data-testid="voice-level" data-level={now.toFixed(2)}>
      {bars.map((l, i) => <span key={i} className={cn('w-[3px] shrink-0 rounded-full', l > 0.02 ? 'bg-brand' : 'bg-border')} style={{ height: `${Math.max(10, Math.round(l * 100))}%` }} />)}
    </div>
  )
}
