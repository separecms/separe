import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Info } from 'lucide-react'
import { useProject } from '@/lib/project'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/app/layout'
import { SUSPENDED_TEXT } from '@/lib/organizations'

/** Settings page title: the shared PageHeader with a rule under it (WS-D 0.12). */
export function SettingsHeader({ title, description, actions, badge, level, plain }: { title: string; description?: ReactNode; actions?: ReactNode; badge?: ReactNode; level?: 1 | 2; /** No rule under the header: tabs follow and draw their own (TES-730). */ plain?: boolean }) {
  return <PageHeader title={title} description={description} actions={actions} badge={badge} bordered={!plain} level={level} />
}

/** Label/description on the left, control on the right (stacks on mobile). */
export function SettingRow({ label, description, htmlFor, children, className }: { label: ReactNode; description?: ReactNode; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div data-setting="" className={cn('grid gap-3 py-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-8', className)}>
      <div className="space-y-1"><label htmlFor={htmlFor} className="text-sm font-medium">{label}</label>{description && <p className="text-sm text-muted-foreground">{description}</p>}</div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

export function ReadOnlyNotice({ hidden }: { /** The section shows nothing to non-admins (instead of read-only values): say so. */ hidden?: string } = {}) {
  const p = useProject()
  if (p.can('admin')) return null
  // 0.18: a suspended organization makes every project read-only, whatever the person's role.
  if (p.suspended) return <Alert><Info /><AlertTitle>Read-only: {SUSPENDED_TEXT.title.toLowerCase()}</AlertTitle><AlertDescription>{SUSPENDED_TEXT.description}</AlertDescription></Alert>
  return (
    <Alert><Info /><AlertTitle>Read-only</AlertTitle><AlertDescription>Your role on this project is <span className="font-medium capitalize">{p.role}</span>. {hidden ?? 'Changing settings needs the admin role.'}</AlertDescription></Alert>
  )
}

/**
 * TES-517 (B14): how long a log is kept, on the screen that owns the log. A project's retention is edited in one place,
 * Settings › Data retention; `to` is that page (p.to('settings', 'retention')), or null for people who cannot open it.
 */
export function KeptFor({ label, kept, to, className }: { /** Left out inside a SettingRow, which has its own label. */ label?: string; kept: ReactNode; to: string | null; className?: string }) {
  return (
    <div className={cn('space-y-1.5', className)} data-testid="kept-for">
      {label && <div className="text-sm font-medium">{label}</div>}
      <p className="text-sm"><span className="tabular-nums">{kept}</span><span className="text-muted-foreground"> · </span>
        {to ? <Link to={to} className="underline underline-offset-4 hover:text-foreground">Change in Data retention</Link> : <span className="text-muted-foreground">Project admins change it in Data retention</span>}</p>
    </div>
  )
}
