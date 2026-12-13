// TES-778: a person's first minutes in the Studio, the parts without React: the role the welcome speaks to (from the
// project permissions, no question asked), its copy and first actions per role, and the one registry of the "what is
// where" tour. A tour step points at a `data-tour` anchor in the shared chrome (ProjectLayout, the top bar); a step
// whose anchors are all missing or hidden (a collapsed section, a module that is off, a narrow window) is left out.
// The engine is components/onboarding/Tour.tsx; the state lives on the server (src/setup/welcome.ts). No imports:
// node's test runner loads this file (test/welcome.test.ts).

export type WelcomeRole = 'editor' | 'developer' | 'admin'

/** The role the welcome speaks to: admin (team, settings), developer (schema, API, website) or editor (content). */
export function welcomeRole(who: { admin: boolean; can: (perm: string) => boolean }): WelcomeRole {
  if (who.admin) return 'admin'
  if (who.can('schema:write')) return 'developer'
  return 'editor'
}

/** A suggested first action: a Studio path under /p/<project>/<dataset>/ and what it is for. */
export interface WelcomeAction { id: string; label: string; description: string; path: string[]; perm?: string }

export interface WelcomeCopy {
  /** One line under the project's name. */
  lead: string
  /** Two or three things to do first. */
  actions: WelcomeAction[]
  /** What an agent does for this role (the "Connect your agent" step). */
  agent: string
}

export const WELCOME_COPY: Record<WelcomeRole, WelcomeCopy> = {
  editor: {
    lead: 'You write and publish content here. Drafts stay private until you publish them, and every change is kept.',
    actions: [
      { id: 'content', label: 'Open Content', description: 'Your documents, grouped the way your team set them up.', path: ['content'] },
      { id: 'media', label: 'Open Media', description: 'Upload images and files once, use them in any document.', path: ['media'] },
      { id: 'help', label: 'Read the editing guide', description: 'Fields, drafts, publishing and history in a few minutes.', path: ['help', 'guides', 'studio', 'editor'] },
    ],
    agent: 'An agent is an AI assistant, such as Claude or ChatGPT, that works in this project for you: it finds documents, drafts text and fixes typos. It signs in as you and only writes drafts. You decide what is published.',
  },
  developer: {
    lead: 'You shape the content model and connect websites and apps to it.',
    actions: [
      { id: 'schema', label: 'Open Schema', description: 'Document types and their fields.', path: ['schema'], perm: 'schema:write' },
      { id: 'query', label: 'Try a query', description: 'Run GROQ against your content and see the result.', path: ['query'], perm: 'content:read' },
      { id: 'api', label: 'API settings', description: 'Tokens, CORS origins and webhooks for your website.', path: ['settings', 'api'] },
    ],
    agent: 'Connect Claude Code, Cursor, Codex or any MCP client. It signs in as you, with your role: it reads the schema, queries content and writes drafts. People review and publish.',
  },
  admin: {
    lead: 'You run this project: its people, its settings and how content gets published.',
    actions: [
      { id: 'members', label: 'Invite your team', description: 'Add people and choose what each role may do.', path: ['settings', 'members'] },
      { id: 'dashboard', label: 'Getting started', description: 'The setup checklist of this project, on the dashboard.', path: ['dashboard'] },
      { id: 'settings', label: 'Project settings', description: 'Websites, languages, email, backups and modules.', path: ['settings'] },
    ],
    agent: 'Connect Claude, Cursor, Codex or any MCP client. It signs in as you, with your role, and works on drafts; people review and publish. Robots such as CI get a project token instead.',
  },
}

/**
 * TES-820: the line under the project's name. The editor's copy speaks to people who write and publish; a viewer reads
 * and a contributor writes drafts that someone else publishes, so each gets a line that says what their role does.
 */
export function welcomeLead(role: WelcomeRole, can: (perm: string) => boolean): string {
  if (role !== 'editor' || can('content:publish')) return WELCOME_COPY[role].lead
  if (!can('content:write')) return 'You read this project\'s content here: its documents, media and their history. Your role does not change them.'
  return 'You write drafts here; an editor or admin publishes them. Drafts stay private until then, and every change is kept.'
}

/** The actions this person may open (an action with a permission needs it). */
export const welcomeActions = (role: WelcomeRole, can: (perm: string) => boolean) => WELCOME_COPY[role].actions.filter((a) => !a.perm || can(a.perm))

/** One stop of the tour. `anchors` are `data-tour` values, tried in order; `body` may differ per anchor. */
export interface TourStep { id: string; title: string; anchors: string[]; body: string | Record<string, string> }

/** The "what is where" tour: one sentence each, on the real UI. */
export const TOUR_STEPS: TourStep[] = [
  { id: 'projects', title: 'Projects', anchors: ['project-switcher'], body: 'Switch between your projects here; each has its own content, team and settings.' },
  { id: 'content', title: 'Content', anchors: ['nav-content'], body: 'Every document lives in Content: open a type, write a draft and publish it when it is ready.' },
  { id: 'ask', title: 'Ask', anchors: ['ask'], body: 'Ask the assistant about this project, or let it find and draft things for you.' },
  { id: 'tasks', title: 'Tasks', anchors: ['nav-tasks', 'search'], body: {
    'nav-tasks': 'Approvals and reviews that wait for you are in Tasks.',
    search: 'Search opens any screen, including Tasks, where approvals and reviews wait for you.',
  } },
  { id: 'help', title: 'Help', anchors: ['help', 'account'], body: {
    help: 'Guides for every screen are in Help, and so is this tour.',
    account: 'Help, your account and the Studio\'s look are in this menu, and Help can replay this tour.',
  } },
]

/** A step as it runs: the anchor that was found and the sentence for it. */
export interface ResolvedStep { id: string; title: string; anchor: string; body: string }

/** The steps whose anchor is on screen now (`present` says whether an anchor is there and visible). */
export function resolveTour(steps: TourStep[], present: (anchor: string) => boolean): ResolvedStep[] {
  const out: ResolvedStep[] = []
  for (const s of steps) {
    const anchor = s.anchors.find(present)
    if (!anchor) continue
    out.push({ id: s.id, title: s.title, anchor, body: typeof s.body === 'string' ? s.body : s.body[anchor] ?? Object.values(s.body)[0] })
  }
  return out
}

/** The server's view of a person's first minutes (GET /v1/auth/onboarding). */
export interface WelcomeState {
  due: boolean
  welcome: { status: 'done' | 'skipped' | null; at: string | null }
  tour: { status: 'done' | 'skipped' | null; at: string | null; seen: string[] }
  agent: { status: 'connected' | 'skipped' | null; at: string | null }
  resetAt: string | null
}

/**
 * Has the person's agent connected since `since` (ms)? A credential first used (or used again) from a minute before
 * the step opened (the server writes a credential's last use at most once a minute), or an app connected since then.
 */
export function agentConnectedSince(access: { tokens: { lastUsedAt: string | null }[]; grants: { createdAt: string; lastUsedAt: string | null }[] } | undefined, since: number): boolean {
  if (!access) return false
  const after = (t: string | null, slack = 0) => !!t && Date.parse(t) >= since - slack
  return access.tokens.some((t) => after(t.lastUsedAt, 60_000)) || access.grants.some((g) => after(g.createdAt) || after(g.lastUsedAt, 60_000))
}

/** localStorage switch the end-to-end specs set so the welcome does not cover the screens they test (e2e/support/fixtures.ts). */
export const WELCOME_TEST_SWITCH = 'separe.e2e.noWelcome'
