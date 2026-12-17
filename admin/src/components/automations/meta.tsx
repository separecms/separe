// TES-281: how step groups and step types look (colour, icon, label), shared by the canvas, the steps view and the palette.
import type { ComponentType } from 'react'
import {
  Bot, Braces, CalendarClock, CircleStop, Clock, FilePen, FilePlus2, Filter, GitBranch, GitFork, Globe, Hand, Inbox, Layers2, Mail,
  Plug, Repeat, Search, Send, Sparkles, Tags, Trash2, Upload, Users, Variable, Webhook, Zap, CircleX, Copy, LayoutTemplate, RefreshCw, Image, Shapes,
  Columns3, Hourglass, ShieldCheck, ClipboardList, UserCheck, BotMessageSquare, MessageSquare, MessageSquareText,
} from 'lucide-react'
import type { StepTypeMeta, TriggerType } from '@/lib/automations'

type Icon = ComponentType<{ className?: string }>
export type Group = StepTypeMeta['group']

export const GROUPS: { id: Group; label: string; icon: Icon; cls: string; dot: string; ring: string }[] = [
  { id: 'logic', label: 'Logic', icon: GitBranch, cls: 'bg-slate-500/10 text-slate-700 dark:text-slate-300', dot: 'bg-slate-500', ring: 'border-l-slate-500' },
  { id: 'content', label: 'Content', icon: FilePen, cls: 'bg-sky-500/10 text-sky-700 dark:text-sky-300', dot: 'bg-sky-500', ring: 'border-l-sky-500' },
  { id: 'ai', label: 'AI', icon: Sparkles, cls: 'bg-violet-500/10 text-violet-700 dark:text-violet-300', dot: 'bg-violet-500', ring: 'border-l-violet-500' },
  { id: 'people', label: 'People', icon: Users, cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-300', dot: 'bg-amber-500', ring: 'border-l-amber-500' },
  { id: 'outbound', label: 'Outbound', icon: Send, cls: 'bg-rose-500/10 text-rose-700 dark:text-rose-300', dot: 'bg-rose-500', ring: 'border-l-rose-500' },
  { id: 'plugin', label: 'Plugins', icon: Plug, cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300', dot: 'bg-emerald-500', ring: 'border-l-emerald-500' },
]
export const groupOf = (g?: string) => GROUPS.find((x) => x.id === g) ?? GROUPS[0]

const TYPE_ICONS: Record<string, Icon> = {
  if: GitBranch, switch: GitFork, forEach: Repeat, parallel: Columns3, waitFor: Hourglass, approval: ShieldCheck, set: Variable, transform: Braces, filter: Filter, delay: Clock, stop: CircleStop, fail: CircleX,
  query: Search, 'content.create': FilePlus2, 'content.patch': FilePen, 'content.publish': Upload, 'content.unpublish': Upload, 'content.delete': Trash2,
  'content.duplicate': Copy, 'content.from_template': LayoutTemplate, 'release.add': Layers2, 'schedule.document': CalendarClock, 'cache.revalidate': RefreshCw, 'taxonomy.tag': Tags,
  'ai.action': Sparkles, 'ai.classify': Tags, 'ai.extract': Braces, 'ai.generate': Bot, 'ai.agent': BotMessageSquare, 'notify.studio': Inbox, // TES-551 (M2): ai.agent
  'http.request': Globe, 'webhook.send': Webhook, 'email.send': Mail, 'submission.update': UserCheck, // TES-589
  notify: Inbox, 'channel.post': MessageSquare, 'comment.add': MessageSquareText, 'content.find': Search, 'content.upsert': FilePen, 'ai.saved_action': Sparkles, // TES-857
}
export const stepIcon = (type: string, group?: string): Icon => TYPE_ICONS[type] ?? groupOf(group).icon

const TRIGGER_ICONS: Partial<Record<TriggerType, Icon>> = {
  'content.changed': FilePen, 'content.matches': Filter, schedule: CalendarClock, 'date.relative': Clock, 'form.submitted': ClipboardList, 'submission.status': Inbox, 'submission.assigned': UserCheck,
  'release.published': Layers2, 'asset.uploaded': Image, 'schema.changed': Shapes, manual: Hand, incoming: Webhook, mcp: Bot,
}
export const triggerIcon = (type?: string): Icon => TRIGGER_ICONS[type as TriggerType] ?? Zap

/** TES-857: the palette's step categories and the trigger picker's, in words (StepTypeMeta.category, TriggerTypeMeta.category). */
export const STEP_CATEGORIES: { id: string; label: string; hint: string }[] = [
  { id: 'notify', label: 'Tell people', hint: 'Emails, Studio notifications, channels, comments, approvals' },
  { id: 'content', label: 'Work with content', hint: 'Find, update, create, publish' },
  { id: 'flow', label: 'Decide and wait', hint: 'Conditions, waits, loops' },
  { id: 'ai', label: 'AI', hint: 'Write, translate, sort, extract' },
  { id: 'connect', label: 'Connect other apps', hint: 'Webhooks and APIs' },
  { id: 'advanced', label: 'Advanced', hint: 'Values, GROQ, errors, caches' },
]
export const TRIGGER_CATEGORIES: { id: string; label: string }[] = [
  { id: 'content', label: 'Content' }, { id: 'forms', label: 'Forms' }, { id: 'time', label: 'Time' }, { id: 'other', label: 'Other' },
]

export const SIDE_EFFECT_LABEL = { none: 'No side effects', content: 'Changes content', external: 'Calls an external service' } as const
