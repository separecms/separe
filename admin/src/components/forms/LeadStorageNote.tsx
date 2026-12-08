// WS-C (0.12): where form submissions are stored and who can see them, in plain language, so nobody needs the words
// "private type". Also the difference between a private form (these records only) and a private dataset (everything).
import { Lock, Users, Globe, Database } from 'lucide-react'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'

export function LeadStorageNote({ className, compact = false }: { className?: string; compact?: boolean }) {
  const p = useProject()
  const pub = p.dataset?.visibility !== 'private'
  const row = (Icon: typeof Lock, title: string, text: React.ReactNode) => (
    <li className="flex gap-3">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 text-sm"><span className="font-medium">{title}</span> <span className="text-muted-foreground">{text}</span></span>
    </li>
  )
  return (
    <section aria-label="Where submissions are stored" className={cn('rounded-lg border bg-muted/20 p-3', className)}>
      <ul className="space-y-2.5">
        {row(Lock, 'Stored privately in this project.', <>Each submission becomes a record in the Submissions screen. Your website can add new ones but can never read them back, and they never appear in the public API, search or caches.</>)}
        {row(Users, 'Who can see them:', <>project members whose role can read content, and only the API tokens or agents you allow to read private data.</>)}
        {!compact && row(Database, `Dataset “${p.ds}”${pub ? ' stays public.' : ' is private.'}`,
          pub
            ? <>Only these form records are private; your pages and posts stay readable by the website. A <em>private dataset</em> would hide everything in it, so it is meant for a staging copy or an intranet, not for forms.</>
            : <>Nothing in this dataset is readable without a token. Form records stay private on top of that, even for tokens that may read the dataset.</>)}
        {!compact && row(Globe, 'Submitting:', <>visitors post to the form's address from your website, or your server forwards them with a write-only token.</>)}
      </ul>
    </section>
  )
}
