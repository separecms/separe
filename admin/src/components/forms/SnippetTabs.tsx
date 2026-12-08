// 0.12.1: a form's embed code as tabs (server, Next.js, HTML, fetch) with copy buttons. Used by the form builder and
// Form settings (FormEmbed).
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CodeBlock } from '@/components/app/common'
import type { FormSnippets } from '@/lib/forms'

export type SnippetKind = keyof FormSnippets
const SNIPPET_TABS: { id: SnippetKind; label: string; lang: string; note?: string }[] = [
  { id: 'server', label: 'Your server', lang: 'ts', note: 'Recommended: your server forwards the form with a write-only token, which can add submissions but never read them.' },
  { id: 'next', label: 'Next.js', lang: 'tsx' },
  { id: 'html', label: 'HTML', lang: 'html', note: 'Posts straight from the visitor\'s browser: the website\'s address must be an allowed origin. No JavaScript needed.' },
  { id: 'fetch', label: 'fetch', lang: 'js' },
]

/**
 * The embed code of a form as tabs (server, Next.js, HTML, fetch), each with a copy button. Needs no project context.
 * `labels` renames a tab ("Astro (server)") for the framework the site uses.
 */
export function SnippetTabs({ snippets, defaultTab = 'server', labels = {} }: { snippets: FormSnippets; defaultTab?: SnippetKind; labels?: Partial<Record<SnippetKind, string>> }) {
  const tabs = [...SNIPPET_TABS].sort((a, b) => (a.id === defaultTab ? -1 : b.id === defaultTab ? 1 : 0))
  return (
    <Tabs defaultValue={defaultTab}>
      <div className="overflow-x-auto">
        <TabsList variant="segmented" aria-label="Embed code">{tabs.map((t) => <TabsTrigger key={t.id} value={t.id}>{labels[t.id] ?? t.label}</TabsTrigger>)}</TabsList>
      </div>
      {tabs.map((t) => (
        <TabsContent key={t.id} value={t.id} className="space-y-2">
          <CodeBlock code={snippets[t.id]} lang={t.lang} />
          {t.note && <p className="text-xs text-muted-foreground">{t.note}</p>}
        </TabsContent>
      ))}
    </Tabs>
  )
}
