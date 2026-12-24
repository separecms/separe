// The message box of the assistant's chat: the files and the context that go with the message (removable chips), the text
// (Enter sends, Shift+Enter is a new line; files by the paperclip, paste or drop), Send or Stop, and one quiet row: the
// persona, what a message can change and what the conversation cost so far. TES-1000: a message can be spoken (voice/); in
// Craft (`page`) all of it is one large box: the text on top, the row with everything else under it.
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { ArrowUp, Bot, FileText, ListChecks, MapPin, Square, Upload, Workflow, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { fmtTokens, fmtUsd } from '@/lib/ai-governance'
import { totalsLabel } from '@/lib/assistant'
import { insertWords } from '@/lib/craft'
import { cn } from '@/lib/utils'
import { AttachButton, AttachmentChips, attachRules } from './Attachments'
import { ModePicker } from './ModePicker' // TES-945
import { PersonaPicker } from './PersonaPicker'
import { useVoice } from './voice/useVoice'
import { VoiceBar, VoiceButton } from './voice/VoiceInput'
import type { Chat } from './useAssistantChat'

export function Composer({ chat, onRemoveRun, page, placeholder }: { chat: Chat; onRemoveRun?: () => void; /** Craft: one large box. */ page?: boolean; placeholder?: string }) {
  const { status, instance, streaming, files, chips, aboutRun, persona, totals, input } = chat
  const name = status.name
  const rules = attachRules(status.attachments)
  const [dragging, setDragging] = useState(false)
  // The spoken words go where the caret was, for the person to read and edit; they send the message.
  const caret = useRef<[number, number] | null>(null)
  const voice = useVoice({ status: status.voice, api: chat.api, onText: (words) => {
    const [from, to] = caret.current ?? [input.length, input.length]
    const next = insertWords(input, Math.min(from, input.length), Math.min(to, input.length), words)
    const text = next.text.slice(0, status.limits.messageChars)
    chat.setInput(text)
    if (text.length < next.text.length) toast.info('The message is full', { description: 'The end of what you said did not fit.' })
    caret.current = [next.caret, next.caret]
  } })
  const speaking = voice.active
  // The message box is away while the bar is there; when it is back, the keyboard and the caret are where they were.
  const spoke = useRef(false)
  useEffect(() => {
    const el = chat.textarea.current
    if (!speaking && spoke.current && el) { el.focus(); if (caret.current) el.setSelectionRange(...caret.current) }
    spoke.current = speaking
  }, [speaking, chat.textarea])
  const keepCaret = () => { const el = chat.textarea.current; if (el) caret.current = [el.selectionStart, el.selectionEnd] }
  const onSubmit = (e: FormEvent) => { e.preventDefault(); void chat.send(input) }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void chat.send(input) }
  }
  const onPaste = (e: ClipboardEvent) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); files.add(f) } }
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDragging(false); const f = [...e.dataTransfer.files]; if (f.length) files.add(f) }
  const field = (
    <Textarea ref={chat.textarea} value={input} onChange={(e) => chat.setInput(e.target.value)} onKeyDown={onKey} onPaste={onPaste} rows={2} maxLength={status.limits.messageChars}
      placeholder={placeholder ?? `Ask ${name}…`} aria-label={`Message to ${name}`} data-testid="assistant-input"
      className={page ? 'max-h-[40vh] min-h-16 resize-none rounded-none border-0 bg-transparent p-1 text-[15px] leading-relaxed shadow-none focus-visible:ring-0 md:text-[15px] dark:bg-transparent' : 'max-h-40 min-h-16 resize-none pr-11 text-sm'} />
  )
  const action = streaming
    ? <Button type="button" size="icon-sm" variant="secondary" aria-label="Stop" onClick={chat.stop} data-testid="assistant-stop"><Square className="fill-current" /></Button>
    : <Button type="submit" size="icon-sm" aria-label={files.uploading ? 'Send (waiting for the upload)' : 'Send'} disabled={!input.trim() || files.uploading} data-testid="assistant-send"><ArrowUp /></Button>
  // The caret is read before the click takes the focus.
  const mic = !speaking && <span className="contents" onPointerDownCapture={keepCaret} onKeyDownCapture={keepCaret}><VoiceButton voice={voice} /></span>
  return (
    <form onSubmit={onSubmit} data-page={page || undefined}
      className={cn('relative shrink-0', page ? 'rounded-2xl border bg-card p-3 shadow-sm transition-colors focus-within:border-ring' : 'border-t p-3', dragging && 'bg-brand/5')}
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); setDragging(true) } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }} onDrop={onDrop}>
      {dragging && <div className="pointer-events-none absolute inset-1 z-10 flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-brand/60 bg-background/90 text-xs font-medium text-brand" data-testid="assistant-drop"><Upload className="size-4" aria-hidden />Drop {rules.words} to attach</div>}
      <AttachmentChips items={files.items} onRemove={files.remove} />
      {aboutRun && (
        <div className="mb-2 flex">
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs" data-testid="assistant-run-chip" data-kind={aboutRun.kind} data-run={aboutRun.id}>
            {aboutRun.kind === 'agent' ? <Bot className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <Workflow className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
            <span className="truncate"><span className="text-muted-foreground">About · </span>{aboutRun.label}</span>
            <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={`Stop asking about ${aboutRun.label}`} title="Send the next messages without the run" onClick={onRemoveRun}><X className="size-3" /></Button>
          </span>
        </div>
      )}
      {chips.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-1.5" aria-label="Sent with your message" data-testid="assistant-context-chips">
          {chips.map((c) => {
            const Icon = c.kind === 'document' ? FileText : c.kind === 'selection' ? ListChecks : MapPin
            return (
              <li key={c.kind} className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-muted/50 py-0.5 pr-0.5 pl-2 text-xs" title={`Sent with your message: ${c.sends}`}
                data-testid="assistant-context-chip" data-kind={c.kind} data-screen={c.kind === 'screen' ? chat.screenId : undefined}>
                <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{c.kind === 'document' && c.detail ? <><span className="text-muted-foreground">{c.detail} · </span>{c.label}</> : <>{c.label}{c.detail && <span className="text-muted-foreground"> · {c.detail}</span>}</>}</span>
                <Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label={`Do not send ${c.kind === 'document' ? `“${c.label}”` : c.kind === 'selection' ? 'the selection' : `this screen (${c.label})`}`} title="Send without it" onClick={() => chat.removeChip(c.kind)} data-testid="assistant-context-remove"><X className="size-3" /></Button>
              </li>
            )
          })}
        </ul>
      )}
      {page ? <>{speaking && <VoiceBar voice={voice} className="min-h-16" />}{!speaking && field}</> : (
        <div className="relative">{speaking ? <VoiceBar voice={voice} className="min-h-16" /> : <>{field}<div className="absolute right-2 bottom-2">{action}</div></>}</div>
      )}
      {/* TES-770: one quiet row: attach, the persona, what a message can change, and what this chat cost so far. */}
      <div className={cn('flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground', page ? 'mt-2 [&_button]:text-xs' : 'mt-1.5')}>
        <AttachButton accept={rules.accept} words={rules.words} disabled={streaming || files.items.filter((x) => x.status !== 'error').length >= files.max} onFiles={files.add} />
        {!page && mic}
        {persona && <PersonaPicker personas={chat.personas} value={persona.id} onChange={chat.pickPersona} disabled={streaming} />}
        {status.canDoIt && <ModePicker value={chat.mode} onChange={(m) => void chat.setMode(m)} disabled={streaming || chat.loading} />}
        {!instance && !status.canPropose
          ? <span className="truncate" data-testid="assistant-read-only">Read-only here</span>
          : !status.canDoIt && !(totals && totals.inputTokens + totals.outputTokens > 0) && <span className="truncate" title={instance ? 'Every change waits for your click on Run.' : 'Edits come as proposals to apply; other changes wait for your click on Run.'}>{instance ? 'Changes wait for you' : 'Nothing changes without you'}</span>}
        {totals && (totals.inputTokens + totals.outputTokens > 0) && <span className="ml-auto min-w-0 truncate tabular-nums" data-testid="assistant-totals" title={`This conversation: ${fmtTokens(totals.inputTokens)} tokens in, ${fmtTokens(totals.outputTokens)} out, ${fmtUsd(totals.costUsd)}`}>{totalsLabel(totals)}</span>}
        {page && <div className={cn('flex shrink-0 items-center gap-1', !(totals && totals.inputTokens + totals.outputTokens > 0) && 'ml-auto')}>{mic}{!speaking && action}</div>}
      </div>
    </form>
  )
}
