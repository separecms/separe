// TES-351, TES-384: the `code` field type (and Portable Text block), @sanity/code-input's value: { _type: 'code', code,
// language?, filename?, highlightedLines? }. The Studio's CodeEditor with line numbers and syntax highlighting
// (highlight.js, loaded per language on first use): Tab and Shift+Tab indent and outdent (Escape, then Tab, leaves the
// editor, so the keyboard is never trapped), Enter keeps the indentation. A language select (options.languages or
// Sanity's languageAlternatives, else common languages; options.language is the default), a filename with
// options.withFilename, highlighted lines (click a line number, the "Highlight lines" button for the selected lines, or
// type them: "2, 4-6") and a copy button.
import { useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { Check, Code2, Copy, Highlighter } from 'lucide-react'
import { opt } from '@/lib/fieldtypes'
import { useHighlighter } from '@/lib/highlight'
import { CodeEditor, EDITOR_LINE_PX, EDITOR_PAD_PX } from '@/components/app/CodeEditor'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { WidgetProps } from './context'
import { CODE_LANGUAGES } from './summaries'
import { copy } from '@/components/app/common'

export interface CodeValue { _type?: string; _key?: string; code?: string; language?: string; filename?: string; highlightedLines?: number[]; [k: string]: unknown }

export { CODE_LANGUAGES, languageTitle } from './summaries' // TES-472
const INDENT = '  '
/** The editor grows with the code up to this many lines, then scrolls. */
const MAX_LINES = 24

/** The field's language choices: options.languages or options.languageAlternatives ({ title, value } or names), else CODE_LANGUAGES. */
export function languageChoices(field: unknown): { title: string; value: string }[] {
  const alts = opt<unknown[]>(field as never, 'languages') ?? opt<unknown[]>(field as never, 'languageAlternatives')
  if (!Array.isArray(alts) || !alts.length) return CODE_LANGUAGES
  return alts.map((a: any) => (typeof a === 'string' ? { title: CODE_LANGUAGES.find((l) => l.value === a)?.title ?? a, value: a } : { title: String(a?.title ?? a?.value ?? ''), value: String(a?.value ?? '') })).filter((a) => a.value)
}

/** "2, 4-6" ↔ [2, 4, 5, 6] (ranges are written back compactly). */
export function formatLines(lines?: number[]): string {
  if (!Array.isArray(lines) || !lines.length) return ''
  const sorted = [...new Set(lines)].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b)
  const out: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    let j = i
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++
    out.push(j > i ? `${sorted[i]}-${sorted[j]}` : String(sorted[i]))
    i = j
  }
  return out.join(', ')
}
export function parseLines(text: string): number[] | null {
  const out = new Set<number>()
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part)
    if (!m) return null
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a
    for (let i = Math.min(a, b); i <= Math.max(a, b) && out.size < 5000; i++) if (i > 0) out.add(i)
  }
  return [...out].sort((a, b) => a - b)
}
/** Toggle lines: all of them on when any is off, else all off. */
export function toggleLines(current: number[] | undefined, lines: number[]): number[] {
  const set = new Set(current ?? [])
  const allOn = lines.every((n) => set.has(n))
  for (const n of lines) if (allOn) set.delete(n); else set.add(n)
  return [...set].sort((a, b) => a - b)
}
/** The 1-based lines a textarea selection touches. */
function selectedLines(text: string, start: number, end: number): number[] {
  const first = text.slice(0, start).split('\n').length
  const last = text.slice(0, end > start && text[end - 1] === '\n' ? end - 1 : end).split('\n').length
  return Array.from({ length: Math.max(1, last - first + 1) }, (_, i) => first + i)
}

/** Replace the textarea's selection with text so the browser's own undo keeps working. */
function insertText(el: HTMLTextAreaElement, text: string, select?: [number, number]) {
  el.focus()
  // execCommand keeps the native undo stack; setRangeText is the fallback where it is gone.
  if (!document.execCommand?.('insertText', false, text)) {
    el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  if (select) el.setSelectionRange(select[0], select[1])
}

export function CodeInput({ field, value, onChange, id, readOnly }: WidgetProps<CodeValue>) {
  const v: CodeValue = value && typeof value === 'object' ? value : {}
  const code = typeof v.code === 'string' ? v.code : ''
  const langs = useMemo(() => languageChoices(field), [field])
  const fallbackLang = opt<string>(field, 'language')
  const lang = v.language ?? fallbackLang ?? ''
  const choices = lang && !langs.some((l) => l.value === lang) ? [...langs, { title: lang, value: lang }] : langs
  const showFilename = opt<boolean>(field, 'withFilename') === true || !!v.filename
  const ref = useRef<HTMLTextAreaElement>(null)
  const lastClicked = useRef<number | null>(null)
  const [tabLeaves, setTabLeaves] = useState(false)
  const [linesText, setLinesText] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const hintId = useId()
  const hl = useHighlighter(lang)
  const set = (patch: Partial<CodeValue>) => {
    const next: CodeValue = { ...v, _type: v._type ?? 'code', ...patch }
    for (const k of ['code', 'language', 'filename'] as const) if (next[k] === '' || next[k] === undefined) delete next[k]
    if (!next.highlightedLines?.length) delete next.highlightedLines
    const empty = Object.keys(next).every((k) => k.startsWith('_'))
    onChange(empty ? undefined : next)
  }
  const lineCount = Math.max(1, code.split('\n').length)
  const highlighted = useMemo(() => new Set(v.highlightedLines ?? []), [v.highlightedLines])
  const outOfRange = (v.highlightedLines ?? []).filter((n) => n > lineCount)

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget
    if (e.key === 'Escape') { setTabLeaves(true); return }
    if (readOnly) return
    if (e.key === 'Tab' && !tabLeaves && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      const { selectionStart: s, selectionEnd: end, value: text } = el
      const lineStart = text.lastIndexOf('\n', s - 1) + 1
      if (!e.shiftKey && s === end) return insertText(el, INDENT)
      // Indent or outdent every line the selection touches.
      const block = text.slice(lineStart, end)
      const lines = block.split('\n')
      const changed = e.shiftKey ? lines.map((l) => l.replace(/^( {1,2}|\t)/, '')) : lines.map((l) => INDENT + l)
      const out = changed.join('\n')
      el.setSelectionRange(lineStart, end)
      insertText(el, out, [lineStart, lineStart + out.length])
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Keep the current line's indentation.
      const { selectionStart: s, value: text } = el
      const line = text.slice(text.lastIndexOf('\n', s - 1) + 1, s)
      const indent = /^[ \t]*/.exec(line)?.[0] ?? ''
      if (indent) { e.preventDefault(); insertText(el, '\n' + indent) }
    }
  }

  /** A line number click toggles that line; Shift+click toggles the range from the last clicked line. */
  const onLineClick = (line: number, e: MouseEvent) => {
    if (readOnly) return
    const from = e.shiftKey && lastClicked.current ? lastClicked.current : line
    const range = Array.from({ length: Math.abs(line - from) + 1 }, (_, i) => Math.min(from, line) + i)
    lastClicked.current = line
    set({ highlightedLines: toggleLines(v.highlightedLines, range) })
  }
  /** The "Highlight lines" button toggles the lines of the editor's selection (or the caret's line). */
  const toggleSelection = () => {
    const el = ref.current
    if (!el) return
    set({ highlightedLines: toggleLines(v.highlightedLines, selectedLines(el.value, el.selectionStart, el.selectionEnd)) })
  }
  const copyCode = async () => { if (await copy(code, 'Code copied')) { setCopied(true); setTimeout(() => setCopied(false), 1500) } }

  const highlighter = hl.status === 'ready' ? (text: string) => <span dangerouslySetInnerHTML={{ __html: hl.html(text) }} />
    : lang === 'groq' ? undefined : (text: string) => text
  const minHeight = Math.min(Math.max(lineCount + 1, 6), MAX_LINES) * EDITOR_LINE_PX + 2 * EDITOR_PAD_PX + 2

  return (
    <div className="@container space-y-2" data-testid="code-input" data-highlight={hl.status}>
      <div className={showFilename
        ? 'grid gap-2 @min-[34rem]:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_minmax(0,8rem)] @min-[22rem]:max-[34rem]:grid-cols-2'
        : 'grid gap-2 @min-[22rem]:grid-cols-[minmax(0,11rem)_minmax(0,8rem)]'}>
        <div className="space-y-1">
          <Label htmlFor={`${id}-lang`} className="text-xs text-muted-foreground">Language</Label>
          <Select value={lang || 'text'} disabled={readOnly} onValueChange={(l) => set({ language: l })}>
            <SelectTrigger id={`${id}-lang`} size="sm" className="w-full" aria-label="Language"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72">{choices.map((l) => <SelectItem key={l.value} value={l.value}>{l.title}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {showFilename && (
          <div className="space-y-1">
            <Label htmlFor={`${id}-file`} className="text-xs text-muted-foreground">Filename <span className="font-normal">(optional)</span></Label>
            <Input id={`${id}-file`} className="h-8 font-mono text-xs" placeholder="e.g. app/page.tsx" value={v.filename ?? ''} readOnly={readOnly} onChange={(e) => set({ filename: e.target.value })} />
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor={`${id}-lines`} className="text-xs text-muted-foreground">Highlight lines</Label>
          <Input id={`${id}-lines`} className="h-8 font-mono text-xs" placeholder="e.g. 2, 4-6" readOnly={readOnly}
            value={linesText ?? formatLines(v.highlightedLines)} aria-invalid={linesText !== null && parseLines(linesText) === null ? true : undefined}
            onChange={(e) => { setLinesText(e.target.value); const n = parseLines(e.target.value); if (n) set({ highlightedLines: n }) }}
            onBlur={() => setLinesText(null)} />
        </div>
      </div>
      <CodeEditor id={id} label="Code" value={code} onChange={(c) => { setTabLeaves(false); set({ code: c }) }} readOnly={readOnly}
        lang="groq" highlighter={highlighter} wrap={false} lineNumbers highlightedLines={highlighted} onLineClick={readOnly ? undefined : onLineClick}
        onKeyDown={onKeyDown} textareaRef={ref} describedBy={hintId} minHeight={minHeight} placeholder="Paste or type code…" className="bg-muted/30"
        textareaProps={{ 'data-testid': 'code-editor', 'aria-busy': hl.status === 'loading' || undefined, onFocus: () => setTabLeaves(false), onBlur: () => setTabLeaves(false) }} />
      <div className="flex flex-col gap-1 @min-[30rem]:flex-row @min-[30rem]:items-start @min-[30rem]:justify-between @min-[30rem]:gap-3">
        <p id={hintId} className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
          <Code2 className="size-3.5 shrink-0" />
          <span>
            {tabLeaves ? 'Tab now moves to the next field.' : 'Tab indents, Shift+Tab outdents; Esc, then Tab, leaves the editor. Click a line number to highlight it.'}
            {hl.status === 'error' && <span className="text-amber-700 dark:text-amber-400"> Syntax colours could not load; the code is saved as typed.</span>}
            {outOfRange.length > 0 && <span className="text-amber-700 dark:text-amber-400"> Highlighted line{outOfRange.length === 1 ? '' : 's'} {outOfRange.join(', ')} past the end.</span>}
          </span>
        </p>
        <div className="order-first flex shrink-0 items-center justify-end gap-1 @min-[30rem]:order-none">
          {!readOnly && (
            <Tooltip><TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onMouseDown={(e) => e.preventDefault()} onClick={toggleSelection} data-testid="code-highlight-toggle">
                <Highlighter className="size-3.5" />Highlight selection
              </Button>
            </TooltipTrigger><TooltipContent>Highlight or un-highlight the lines of the selection</TooltipContent></Tooltip>
          )}
          <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={copyCode} disabled={!code} data-testid="code-copy" aria-label={copied ? 'Copied' : 'Copy code'}>
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}{copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </div>
    </div>
  )
}
