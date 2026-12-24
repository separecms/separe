// TES-770: the questions the empty chat suggests, from where the person is (the one location source, TES-776:
// currentLocation) and what the assistant can do for them there. TES-934: a question names the tool that answers it, and
// is shown only when that tool is in the person's list (`tools` of the assistant's status): the server makes the list
// from their permissions, a read-only role and the modules that are on, so there is no second list of roles here.
// A persona's own starters win over these (the panel decides).
import type { AssistantLocation } from './assistant-context.ts'

export interface SuggestionContext {
  scope: 'project' | 'instance'
  /** The names of the tools the assistant can use for this person here (GET …/ai/assistant/status `tools`). */
  tools: readonly string[]
  /** The instance role (instance scope): which server screens the person has. */
  role?: 'instance_admin' | 'organization_admin' | 'member' | null
  /** The open document's type title, when the editor shows one. */
  docType?: string | null
  /** The open document is one the person may not change (its type, a lock). */
  docReadOnly?: boolean
}

/** A question, and the tool it needs; without one everybody who can use the assistant can ask it. */
type Idea = string | { ask: string; tool: string; /** Asked instead without the tool. */ or?: string } | false | null | undefined
type Rule = { match: (id: string) => boolean; ideas: (l: AssistantLocation, c: SuggestionContext) => Idea[] }
const is = (...ids: string[]) => (id: string) => ids.some((x) => id === x || id.startsWith(`${x}.`))
const typeOf = (l: AssistantLocation) => (typeof l.params?.type === 'string' ? l.params.type : null)
/** What the person has to be able to do: the tools that only they get who may do it (permission, module). */
const EDIT = 'propose_edit', CREATE = 'propose_create', SCHEMA = 'upsert_type', ALT_TEXT = 'update_assets', LOG = 'get_activity_event', MEMBERS = 'list_members', SETTINGS = 'update_settings'

const PROJECT: Rule[] = [
  { match: is('editor'), ideas: (_l, c) => [
    `Summarize this ${c.docType?.toLowerCase() ?? 'document'}`,
    ...(c.docReadOnly ? ['What could be improved here?', 'Which fields are empty?'] : [
      { ask: 'Suggest a better title', tool: EDIT, or: 'What could be improved here?' },
      { ask: 'Write a meta description for this page', tool: EDIT, or: 'Which fields are empty?' }]),
  ] },
  { match: is('content'), ideas: (l) => {
    const t = typeOf(l)
    const what = t ? `${t} documents` : 'documents'
    return [l.selection ? `Summarize the ${l.selection.count} selected documents` : `Which ${what} changed this week?`, `Find ${what} with empty fields`, { ask: t ? `Draft a new ${t}` : 'Draft a new post', tool: CREATE }]
  } },
  { match: is('media'), ideas: (l) => [
    { ask: l.selection ? 'Describe the selected images' : 'Which images have no alt text?', tool: 'list_assets' }, { ask: 'Which files are not used anywhere?', tool: 'list_assets' },
    { ask: 'Write alt text for images without one', tool: ALT_TEXT }] },
  { match: is('schema'), ideas: () => [
    'Explain this content model', 'Which fields are required?',
    { ask: 'Add an SEO description field to posts', tool: SCHEMA, or: 'Which types reference each other?' },
  ] },
  { match: is('query'), ideas: () => ['Explain this query', 'Write a query for the newest posts', 'Why does this query return nothing?'] },
  { match: is('inbox'), ideas: () => [{ ask: 'What waits for me?', tool: 'list_inbox' }, { ask: 'Which tasks are overdue?', tool: 'list_tasks' }, { ask: 'Summarize the open tasks', tool: 'list_tasks' }] }, // TES-879: All tasks is in the Inbox
  { match: is('releases', 'release'), ideas: () => [{ ask: 'What is in the next release?', tool: 'list_releases' }, { ask: 'Which releases are scheduled?', tool: 'list_releases' }, { ask: 'Which drafts are not in a release yet?', tool: 'add_to_release' }] },
  { match: is('trash'), ideas: () => [{ ask: 'What was deleted this week?', tool: 'list_deleted_documents' }, { ask: 'Who deleted these documents?', tool: 'list_deleted_documents' }] },
  { match: is('submissions'), ideas: () => [{ ask: 'Summarize the newest submissions', tool: 'list_submissions' }, { ask: 'How many submissions came in this week?', tool: 'list_submissions' }] },
  { match: is('discussions', 'discussion'), ideas: () => [{ ask: 'Summarize this discussion', tool: 'get_discussion' }, { ask: 'Which discussions wait for an answer?', tool: 'list_discussions' }] },
  { match: is('calendar'), ideas: () => [{ ask: 'What is scheduled this week?', tool: 'list_calendar' }, { ask: 'Which posts go live next?', tool: 'list_calendar' }] },
  { match: is('translations'), ideas: () => [{ ask: 'Which documents miss a translation?', tool: 'get_translation_status' }, { ask: 'What changed since the last translation?', tool: 'get_translation_status' }] },
  { match: is('analytics'), ideas: () => [{ ask: 'Which pages had the most views this week?', tool: 'query_analytics' }, { ask: 'What changed in traffic?', tool: 'get_analytics_overview' }] },
  { match: is('activity'), ideas: () => [{ ask: 'What changed today?', tool: LOG }, { ask: 'Who edited the most this week?', tool: LOG }] },
  { match: is('settings'), ideas: () => ['Explain these settings', { ask: 'Who are the members of this project?', tool: MEMBERS, or: 'What can I do in this project?' }, { ask: 'Is anything here set up wrong?', tool: SETTINGS }] },
  { match: is('home', 'dashboard'), ideas: () => ['What changed in this project this week?', 'Find posts without a description', { ask: 'Draft a post announcing our next release', tool: CREATE }] },
]

const STATUS = 'get_instance_status', DOCS = 'read_docs', API = 'call_api'
const SERVER: Rule[] = [
  { match: is('server-admin.health'), ideas: () => [{ ask: 'Is my server healthy?', tool: STATUS }, { ask: 'What do these warnings mean?', tool: STATUS }, { ask: 'Is email set up right?', tool: STATUS }] },
  { match: is('server-admin.backups'), ideas: () => [{ ask: 'Are my backups set up?', tool: 'get_server_backups' }, { ask: 'When did the last backup run?', tool: 'get_server_backups' }, { ask: 'How do I restore a backup?', tool: DOCS }] },
  { match: is('server-admin.updates'), ideas: () => [{ ask: 'Is there a new version?', tool: STATUS }, { ask: 'How do I upgrade Separe?', tool: DOCS }, { ask: 'What changed in the last release?', tool: DOCS }] },
  { match: is('server-admin.users', 'server-admin.organizations'), ideas: () => [{ ask: 'Who signed up this week?', tool: API }, { ask: 'How do I invite someone?', tool: DOCS }, { ask: 'Who are the instance admins?', tool: API }] },
  { match: is('server-admin.ai'), ideas: () => [{ ask: 'Which models are set up?', tool: 'list_ai_models' }, { ask: 'What did AI cost this month?', tool: API }, { ask: 'How do I add a fallback model?', tool: DOCS }] },
  { match: is('server-admin.firewall', 'server-admin.traffic', 'server-admin.sign-ins', 'server-admin.security'), ideas: () => [{ ask: 'Is anyone probing this server?', tool: API }, { ask: 'Explain these firewall rules', tool: API }, { ask: 'Which sign-ins failed today?', tool: API }] },
  { match: is('server-admin.email'), ideas: () => [{ ask: 'Is email set up right?', tool: STATUS }, { ask: 'How do I use my own SMTP server?', tool: DOCS }, { ask: 'Why did an email not arrive?', tool: 'list_email_messages' }] },
  { match: is('server-admin.modules'), ideas: () => [{ ask: 'Which modules are on?', tool: 'get_settings' }, { ask: 'What does each module do?', tool: DOCS }, { ask: 'How do I turn a module off for one project?', tool: DOCS }] },
  { match: is('server-admin'), ideas: () => [{ ask: 'Is my server healthy?', tool: STATUS }, { ask: 'Are my backups set up?', tool: 'get_server_backups' }, { ask: 'How do I upgrade Separe?', tool: DOCS }] },
]

const OUTSIDE: Rule[] = [
  { match: is('organization', 'organizations'), ideas: () => [
    { ask: 'Who are the members of my organization?', tool: MEMBERS, or: 'Which projects can I open?' },
    { ask: 'How do I invite someone?', tool: MEMBERS, or: 'Who administers my organization?' },
    { ask: 'Which modules are on for my organization?', tool: SETTINGS }] },
  { match: is('account'), ideas: () => ['How do I connect an AI agent?', 'How do I turn on two-step sign-in?', { ask: 'What does the assistant remember about me?', tool: 'list_my_ai_preferences' }] },
  { match: is('help'), ideas: () => ['Explain this page', 'How do I connect a Next.js site?', 'What can I do in Separe?'] },
]
const MEMBER_DEFAULT: Idea[] = ['Which projects can I open?', 'How do I connect an AI agent?', 'What can I do in Separe?']

/** Three questions for the empty chat here, for this person (never one the assistant cannot act on for them). */
export function suggestionsFor(l: AssistantLocation, c: SuggestionContext): string[] {
  const has = new Set(c.tools)
  const theirs = (ideas: Idea[]) => ideas.flatMap((i) => (!i ? [] : typeof i === 'string' ? [i] : has.has(i.tool) ? [i.ask] : i.or ? [i.or] : [])).slice(0, 3)
  const rules = c.scope === 'project' ? PROJECT : [...(c.role === 'instance_admin' ? SERVER : []), ...OUTSIDE]
  const here = theirs(rules.find((r) => r.match(l.screen.id))?.ideas(l, c) ?? [])
  if (here.length) return here
  if (c.scope === 'project') return theirs(PROJECT.find((r) => r.match('home'))!.ideas(l, c))
  return theirs(c.role === 'instance_admin' ? SERVER.at(-1)!.ideas(l, c) : MEMBER_DEFAULT)
}

// ------------------------------------------------------------------------------------------------ Craft (TES-1000)

/** A way to begin in Craft: a short label and what it does (the card), and the text it puts into the composer, often open at the end for the person to finish. */
export interface Starter { label: string; text: string; draft: string }
export interface CraftContext extends Pick<SuggestionContext, 'scope' | 'tools'> {
  /** `empty`: no document types yet; `types`: types without documents; `content`: both. */
  project?: 'empty' | 'types' | 'content'
}
type StarterRule = Starter & { tool?: string; when?: NonNullable<CraftContext['project']>[] }
const STARTERS: Record<SuggestionContext['scope'], StarterRule[]> = {
  project: [
    { when: ['empty'], tool: SCHEMA, label: 'Build a blog', text: 'Posts with an author, categories and a cover image, and three sample drafts.', draft: 'Build a blog: posts with an author, categories and a cover image. Write three sample drafts about ' },
    { when: ['empty'], tool: SCHEMA, label: 'Build a company website', text: 'Pages made of sections, your team, references and a contact form.', draft: 'Build the content of a company website: pages made of sections, our team, references and a contact form. We are ' },
    { when: ['empty'], tool: SCHEMA, label: 'Build a handbook', text: 'Pages in a tree, each with an owner and a review date.', draft: 'Build a handbook for our team: pages in a tree, with an owner and a review date. It should cover ' },
    { when: ['empty'], tool: SCHEMA, label: 'Describe your own', text: 'Say what you want to manage, and Craft proposes the content model.', draft: 'I want to manage this content: ' },
    { when: ['types', 'content'], tool: SCHEMA, label: 'Extend the content model', text: 'Add types and fields that fit the ones you have.', draft: 'Look at the content model and extend it. We also need ' },
    { when: ['types', 'content'], tool: CREATE, label: 'Write new content', text: 'Drafts in the types you have, for you to read and publish.', draft: 'Write drafts for ' },
    { when: ['types', 'content'], label: 'Review the project', text: 'What to improve in the content model, the content and the settings.', draft: 'Review this project: the content model, the content and the settings. List what to improve, the most important first.' },
    { when: ['content'], tool: EDIT, label: 'Tidy up the content', text: 'Find empty fields, missing descriptions and old information, and fix them.', draft: 'Find documents with empty fields, missing descriptions or old information, make a plan and propose the fixes.' },
    { when: ['content'], tool: ALT_TEXT, label: 'Describe the images', text: 'Write alt text for the images that have none.', draft: 'Find images without alt text and write it for them.' },
    { when: ['types', 'content'], label: 'Explain the content model', text: 'The types, what they are for and how they connect.', draft: 'Explain the content model of this project: the types, what they are for and how they connect.' },
    { when: ['content'], label: 'Find gaps', text: 'Documents with empty fields or no description, by type.', draft: 'Which documents have empty fields or no description? Group them by type.' },
    { when: ['empty', 'types'], label: 'Plan the project', text: 'Talk through what you need before anything is built.', draft: 'Help me plan this project before we build it. It is for ' },
    { label: 'Learn what is possible', text: 'What you can build here, and a good first step.', draft: 'What can I build in this project, and what would you start with?' },
  ],
  instance: [
    { tool: 'create_project', label: 'Create a project', text: 'Say what it is for, and continue in it when it is there.', draft: 'Create a new project for ' },
    { tool: STATUS, label: 'Check this server', text: 'Health, backups, email and updates, with what to fix first.', draft: 'Check this server: health, backups, email and updates. Tell me what to fix first.' },
    { tool: SETTINGS, label: 'Set up my organization', text: 'Look at its settings and suggest what to change.', draft: 'Look at the settings of my organization and suggest what to change. We are ' },
    { tool: MEMBERS, label: 'Review who has access', text: 'People and roles in your organization and its projects.', draft: 'List who has access to my organization and its projects, with their roles, and point out what looks wrong.' },
    { tool: 'list_ai_models', label: 'Review the AI setup', text: 'The models of this server, and what to change.', draft: 'Look at the AI models of this server and suggest what to change.' },
    { label: 'Choose where to start', text: 'Your projects, and what you can do in each of them.', draft: 'Which projects can I open, and what can I do in each of them?' },
    { label: 'Learn what is possible', text: 'What you can build with Separe, for what you need.', draft: 'What can I build with Separe? I need ' },
    { label: 'Connect a website', text: 'The steps to show the content of a project on your site.', draft: 'How do I connect a website to a project? It is made with ' },
    { label: 'Connect an AI agent', text: 'Let your own AI agent work with Separe.', draft: 'How do I connect an AI agent to Separe? I use ' },
  ],
}

/** The four starters of an empty Craft conversation: what fits the project now and what the person's tools can do. */
export function craftStarters(c: CraftContext): Starter[] {
  const has = new Set(c.tools)
  return STARTERS[c.scope].filter((s) => (!s.tool || has.has(s.tool)) && (!s.when || s.when.includes(c.project ?? 'content'))).slice(0, 4).map(({ label, text, draft }) => ({ label, text, draft }))
}

/** Every tool a question names (test/ai-new-user.test.ts: each exists, so a renamed tool does not silently hide one). */
export const suggestionTools = (): string[] => {
  const l = { path: '/', screen: { id: '', label: '' } } as AssistantLocation, c: SuggestionContext = { scope: 'project', tools: [] }
  return [...new Set([...PROJECT, ...SERVER, ...OUTSIDE].flatMap((r) => r.ideas(l, c)).flatMap((i) => (i && typeof i !== 'string' ? [i.tool] : [])).concat(Object.values(STARTERS).flat().flatMap((s) => s.tool ?? [])))]
}
