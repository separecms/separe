// The activity a notification rule can name: every action of the activity log (src/activity/actions.ts), grouped by
// its area, with the sentence it reads as its description. Some actions are named by contract before their module
// records them; a rule may also name any action or prefix the log records later (plugin.<name>.*, …).
import { ACTION_TYPES, CONTENT_VERBS, contentSummary, eventSummary } from '../activity/actions.ts'
import { CATEGORIES, categoryOf, type Category } from '../activity/types.ts'
import { ALL_ACTIONS, MATCH_DIMS } from '../activity/match.ts'
import { DEFAULT_TEMPLATE, PLACEHOLDERS, defaultTemplate } from './render.ts'
import { FORM_SUBMITTED } from './rules.ts'
import type { Level } from '../channels/types.ts'

const TITLES: Record<Category, string> = {
  content: 'Content', media: 'Media', schema: 'Schema', access: 'Members and access', settings: 'Settings', plugins: 'Plugins', automations: 'Automations',
  data: 'Data', security: 'Security', agents: 'AI and agents', system: 'System',
}
/** Actions other modules record by contract (their sentence comes with them). */
const CONTRACT: Record<string, string> = {
  [FORM_SUBMITTED]: 'A visitor sent a form',
  'automation.run.failed': 'An automation run failed after its retries',
  'ai.agent.escalated': 'An AI agent asked a person for help',
  'ai.goal.issues_found': 'A standing goal of an AI agent found issues',
}
/** Actions only the server's activity has (no project or organization records them). */
const INSTANCE_ONLY = /^(instance|instance_token|backups\.|firewall\.|database\.|security\.)/

/** The catalog for a level: groups of { action, description }, the wildcard examples and the template placeholders. */
export function actionCatalog(level: Level) {
  const describe = (a: string) => {
    const [ns, verb] = a.split('.')
    if ((ns === 'document' || ns === 'asset') && (CONTENT_VERBS as readonly string[]).includes(verb)) return contentSummary({ action: a, label: null, type: null, id: null, n: 1 }).replace(/\s+/g, ' ').trim()
    return CONTRACT[a] ?? eventSummary(a, {}, {})
  }
  const all = new Set<string>([...ACTION_TYPES, ...Object.keys(CONTRACT), ...CONTENT_VERBS.filter((v) => v !== 'bulk').map((v) => `document.${v}`), ...['uploaded', 'replaced', 'deleted', 'restored'].map((v) => `asset.${v}`)])
  const groups = new Map<Category, { action: string; description: string; template: { title: string; text: string } }[]>()
  for (const a of [...all].sort()) {
    if (level !== 'instance' && INSTANCE_ONLY.test(a)) continue
    const cat = a === FORM_SUBMITTED ? 'content' : categoryOf(a)
    const list = groups.get(cat) ?? []
    list.push({ action: a, description: describe(a), template: defaultTemplate(a) })
    groups.set(cat, list)
  }
  return {
    level,
    groups: CATEGORIES.filter((c) => groups.has(c)).map((c) => ({ category: c, title: TITLES[c], actions: groups.get(c)! })),
    wildcards: [
      { pattern: 'document.*', description: 'Every content change (published, deleted, …)' },
      { pattern: 'auth.2fa.*', description: 'Two-factor authentication turned on, off, reset or a recovery code used' },
      { pattern: 'automation.*', description: 'Everything about automations' },
      { pattern: ALL_ACTIONS, description: 'Every action (narrow it with the other filters)' },
    ],
    filters: MATCH_DIMS,
    placeholders: PLACEHOLDERS,
    defaultTemplate: DEFAULT_TEMPLATE,
  }
}
