// TES-770: the questions the empty chat suggests, from where the person is (the one location source, TES-776:
// currentLocation) and what they may do there. A suggestion never asks for something the person cannot do: no schema
// changes without schema:write, no edits for a reader, no server questions for someone who is not an instance admin.
// A persona's own starters win over these (the panel decides).
import type { AssistantLocation } from './assistant-location'

export interface SuggestionContext {
  scope: 'project' | 'instance'
  /** Project permissions (project scope): content:write, schema:write, admin, … */
  can: (perm: string) => boolean
  /** The instance role (instance scope). */
  role?: 'instance_admin' | 'organization_admin' | 'member' | null
  /** The open document's type title, when the editor shows one. */
  docType?: string | null
}

type Rule = { match: (id: string) => boolean; ideas: (l: AssistantLocation, c: SuggestionContext) => (string | false | null | undefined)[] }
const is = (...ids: string[]) => (id: string) => ids.some((x) => id === x || id.startsWith(`${x}.`))
const typeOf = (l: AssistantLocation) => (typeof l.params?.type === 'string' ? l.params.type : null)

const PROJECT: Rule[] = [
  { match: is('editor'), ideas: (_l, c) => [
    `Summarize this ${c.docType?.toLowerCase() ?? 'document'}`,
    c.can('content:write') ? 'Suggest a better title' : 'What could be improved here?',
    c.can('content:write') ? 'Write a meta description for this page' : 'Which fields are empty?',
  ] },
  { match: is('content'), ideas: (l, c) => {
    const t = typeOf(l)
    const what = t ? `${t} documents` : 'documents'
    return [l.selection ? `Summarize the ${l.selection.count} selected documents` : `Which ${what} changed this week?`, `Find ${what} with empty fields`, c.can('content:write') && (t ? `Draft a new ${t}` : 'Draft a new post')]
  } },
  { match: is('media'), ideas: (l, c) => [l.selection ? 'Describe the selected images' : 'Which images have no alt text?', 'Which files are not used anywhere?', c.can('assets:write') && 'Write alt text for images without one'] },
  { match: is('schema'), ideas: (_l, c) => [
    'Explain this content model', 'Which fields are required?',
    c.can('schema:write') ? 'Add an SEO description field to posts' : 'Which types reference each other?',
  ] },
  { match: is('query'), ideas: () => ['Explain this query', 'Write a query for the newest posts', 'Why does this query return nothing?'] },
  { match: is('inbox'), ideas: () => ['What waits for me?', 'Which tasks are overdue?', 'Summarize the open tasks'] }, // TES-879: All tasks is in the Inbox
  { match: is('releases', 'release'), ideas: (_l, c) => ['What is in the next release?', 'Which releases are scheduled?', c.can('content:write') && 'Which drafts are not in a release yet?'] },
  { match: is('trash'), ideas: () => ['What was deleted this week?', 'Who deleted these documents?'] },
  { match: is('submissions'), ideas: () => ['Summarize the newest submissions', 'How many submissions came in this week?'] },
  { match: is('discussions', 'discussion'), ideas: () => ['Summarize this discussion', 'Which discussions wait for an answer?'] },
  { match: is('calendar'), ideas: () => ['What is scheduled this week?', 'Which posts go live next?'] },
  { match: is('translations'), ideas: () => ['Which documents miss a translation?', 'What changed since the last translation?'] },
  { match: is('analytics'), ideas: () => ['Which pages had the most views this week?', 'What changed in traffic?'] },
  { match: is('activity'), ideas: () => ['What changed today?', 'Who edited the most this week?'] },
  { match: is('settings'), ideas: (_l, c) => c.can('admin')
    ? ['Explain these settings', 'Who are the members of this project?', 'Is anything here set up wrong?']
    : ['Explain these settings', 'What can I do in this project?'] },
  { match: is('home', 'dashboard'), ideas: (_l, c) => ['What changed in this project this week?', 'Find posts without a description', c.can('content:write') && 'Draft a post announcing our next release'] },
]

const SERVER: Rule[] = [
  { match: is('server-admin.health'), ideas: () => ['Is my server healthy?', 'What do these warnings mean?', 'Is email set up right?'] },
  { match: is('server-admin.backups'), ideas: () => ['Are my backups set up?', 'When did the last backup run?', 'How do I restore a backup?'] },
  { match: is('server-admin.updates'), ideas: () => ['Is there a new version?', 'How do I upgrade Separe?', 'What changed in the last release?'] },
  { match: is('server-admin.users', 'server-admin.organizations'), ideas: () => ['Who signed up this week?', 'How do I invite someone?', 'Who are the instance admins?'] },
  { match: is('server-admin.ai'), ideas: () => ['Which models are set up?', 'What did AI cost this month?', 'How do I add a fallback model?'] },
  { match: is('server-admin.firewall', 'server-admin.traffic', 'server-admin.sign-ins', 'server-admin.security'), ideas: () => ['Is anyone probing this server?', 'Explain these firewall rules', 'Which sign-ins failed today?'] },
  { match: is('server-admin.email'), ideas: () => ['Is email set up right?', 'How do I use my own SMTP server?', 'Why did an email not arrive?'] },
  { match: is('server-admin.modules'), ideas: () => ['Which modules are on?', 'What does each module do?', 'How do I turn a module off for one project?'] },
  { match: is('server-admin'), ideas: () => ['Is my server healthy?', 'Are my backups set up?', 'How do I upgrade Separe?'] },
]

const OUTSIDE: Rule[] = [
  { match: is('organization', 'organizations'), ideas: (_l, c) => c.role === 'organization_admin' || c.role === 'instance_admin'
    ? ['Who are the members of my organization?', 'How do I invite someone?', 'Which modules are on for my organization?']
    : ['Which projects can I open?', 'Who administers my organization?'] },
  { match: is('account'), ideas: () => ['How do I connect an AI agent?', 'How do I turn on two-step sign-in?', 'What does the assistant remember about me?'] },
  { match: is('help'), ideas: () => ['Explain this page', 'How do I connect a Next.js site?', 'What can I do in Separe?'] },
]
const MEMBER_DEFAULT = ['Which projects can I open?', 'How do I connect an AI agent?', 'What can I do in Separe?']

/** Three questions for the empty chat here, for this person (never one they cannot act on). */
export function suggestionsFor(l: AssistantLocation, c: SuggestionContext): string[] {
  const id = l.screen.id
  const rules = c.scope === 'project' ? PROJECT : [...(c.role === 'instance_admin' ? SERVER : []), ...OUTSIDE]
  const rule = rules.find((r) => r.match(id))
  const ideas = rule ? rule.ideas(l, c).filter((x): x is string => typeof x === 'string' && !!x) : []
  if (ideas.length) return ideas.slice(0, 3)
  if (c.scope === 'project') return PROJECT.find((r) => r.match('home'))!.ideas(l, c).filter((x): x is string => typeof x === 'string' && !!x)
  return c.role === 'instance_admin' ? SERVER.at(-1)!.ideas(l, c) as string[] : MEMBER_DEFAULT
}
