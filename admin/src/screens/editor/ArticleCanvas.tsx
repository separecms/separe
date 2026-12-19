// The article layout's writing canvas (`editor.mode: "article"`, src/editor/layout.ts): a calm column in reading width
// (about 70 characters a line) with the title as a large heading, the lead under it and the body in writing mode's own
// editor (slash menu, selection toolbar, article typography; no field chrome). The outline of the headings opens beside
// the text when there is room, else in a sheet. The panels placed below the article follow in the same column, a little
// wider. Editor.tsx renders it on the type's default tab; the sidebar, the header and the footer stay the editor's.
import { useMemo, useRef, useState, type ReactNode } from 'react'
import type { FieldDef } from '@/lib/types'
import { fieldTitle } from '@/lib/schema'
import { cn } from '@/lib/utils'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useForm, issuesUnder } from '@/fields/context'
import { IssueList } from '@/fields/Field'
import { PortableTextInput } from '@/fields/PortableTextInput'
import { Outline } from '@/fields/pt/WritingMode'
import { FieldPresence } from '@/components/realtime/Presence'
import { BodyBar, PageLead, PageTitle, useBodyText, useTextField, useWidth } from './PageText'

/** Room for the outline beside the reading column. */
const OUTLINE_MIN = 1100

export function ArticleCanvas({ title, lead, body, doc, onField, below }: {
  title: FieldDef | null; lead: FieldDef | null; body: FieldDef | null
  doc: Record<string, any>
  onField: (name: string, v: unknown) => void
  /** The panels below the article. */
  below?: ReactNode
}) {
  const f = useForm()
  const rootRef = useRef<HTMLDivElement>(null)
  const wide = useWidth(rootRef) >= OUTLINE_MIN
  const [outlineOpen, setOutlineOpen] = useState(false)
  const titleText = useTextField(title, doc, onField)
  const leadText = useTextField(lead, doc, onField)
  const text = useBodyText(body, doc, onField)
  const titleIssues = useMemo(() => (title ? issuesUnder(f.issueMap, title.name) : []), [f.issueMap, title])
  const leadIssues = useMemo(() => (lead ? issuesUnder(f.issueMap, lead.name) : []), [f.issueMap, lead])
  const focus = (sel: string) => rootRef.current?.querySelector<HTMLElement>(sel)?.focus()
  const focusBody = () => focus('[data-testid=pt-page-editor] [contenteditable=true]')
  const goToHeading = (key: string) => {
    if (!wide) setOutlineOpen(false)
    rootRef.current?.querySelector(`[data-block-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }
  const outline = <Outline headings={text.headings} active={null} onPick={goToHeading} />
  return (
    <div ref={rootRef} className="relative px-5 pb-16 sm:px-10" data-testid="article-canvas">
      {body && wide && outlineOpen && (
        <nav aria-label="Outline" className="absolute top-0 left-6 hidden h-full w-52 min-[1100px]:block" data-testid="page-outline">
          <div className="sticky top-6 max-h-[calc(100vh-14rem)] overflow-y-auto pt-40">
            <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">Outline</p>
            {outline}
          </div>
        </nav>
      )}
      <article className="mx-auto w-full max-w-[40rem] pt-10 sm:pt-14" aria-label="Article">
        {title && (
          <div data-path={title.name} className="scroll-mt-24">
            <div className="flex items-start gap-2">
              <PageTitle id={`f-${title.name}`} value={titleText.value} onChange={titleText.set} readOnly={titleText.readOnly} label={fieldTitle(title)} placeholder={fieldTitle(title)}
                onEnter={() => (lead ? focus('[data-testid=article-lead]') : focusBody())} invalid={titleIssues.some((i) => i.level === 'error')} />
              <span className="mt-3 flex min-h-6 max-w-[40%] shrink-0 items-center empty:hidden" data-testid="page-title-presence"><FieldPresence field={title.name} /></span>
            </div>
            <IssueList issues={titleIssues} className="pb-2" />
          </div>
        )}
        {lead && (
          <div data-path={lead.name} className="mt-3 scroll-mt-24">
            <PageLead field={lead} value={leadText.value} onChange={leadText.set} readOnly={leadText.readOnly} onEnter={focusBody} invalid={leadIssues.some((i) => i.level === 'error')} />
            <IssueList issues={leadIssues} className="pt-1" />
          </div>
        )}
        {body ? (
          <section aria-label={fieldTitle(body)} className={cn('scroll-mt-24', title || lead ? 'mt-6' : '')} data-path={body.name}>
            <BodyBar body={body} text={text} outlineOpen={outlineOpen} onOutline={() => setOutlineOpen(!outlineOpen)} className="sticky top-0 z-10 -mx-2 mb-2 border-b bg-background/95 px-1 backdrop-blur" />
            <PortableTextInput field={body} value={text.value} onChange={text.set} path={text.path} id={'article-' + text.path} readOnly={text.readOnly} variant="page" />
          </section>
        ) : <p className="mt-8 text-sm text-muted-foreground">This type has no rich text field for the article's body.</p>}
      </article>
      {below && <div className="mx-auto mt-14 w-full max-w-[44rem] space-y-3" data-testid="article-below">{below}</div>}
      {body && !wide && (
        <Sheet open={outlineOpen} onOpenChange={setOutlineOpen}>
          <SheetContent side="left" className="w-72 max-w-[85vw] gap-0 p-0" data-testid="page-outline">
            <SheetHeader className="border-b"><SheetTitle>Outline</SheetTitle><SheetDescription className="sr-only">Headings of the text; pick one to scroll to it.</SheetDescription></SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">{outline}</div>
          </SheetContent>
        </Sheet>
      )}
    </div>
  )
}
