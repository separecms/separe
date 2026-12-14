// The naming rule for built-in MCP tools (CONTRIBUTING § MCP tools): `<verb>_<noun…>` in snake_case, with the verb from
// one list. test/mcp-naming.test.ts runs every registered tool through `toolNameProblem`.

/**
 * The verbs a tool name may start with. The first seven cover reading and writing records and have one meaning each:
 *   get     one thing, or one answer about a thing
 *   list    many things (paged)
 *   create  a new thing; fails when it exists
 *   update  merge fields into an existing thing
 *   set     replace one value or switch (on/off, a role, a list)
 *   upsert  create or update, matched by an id or a key
 *   delete  remove
 * The rest are domain actions. Add a verb here only when none of these says it.
 */
export const TOOL_VERBS = [
  'get', 'list', 'create', 'update', 'set', 'upsert', 'delete',
  'add', 'apply', 'ask', 'block', 'call', 'cancel', 'check', 'clean', 'copy', 'decide', 'decode', 'describe', 'discard', 'draft', 'edit', // TES-770: draft (text for a person to review, nothing stored)
  'export', 'geocode', 'import', 'invite', 'merge', 'move', 'preview', 'promote', 'propose',
  'prune', 'purge', 'query', 'react', 'read', 'refresh', 'register', 'rename', 'replace', 'replay', 'reply', 'reschedule', // TES-772: replay (run an AI run again as a new one)
  'resolve', 'restore', 'retry', 'review', 'revert', 'revoke', 'rotate', 'run', 'schedule', 'search', 'send', 'share', 'start', 'submit', 'sync', // TES-556: share (a document with chosen people)
  'test', 'transcribe', 'unblock', 'unshare', 'unsync', 'upload', 'validate', 'verify', 'wait', 'write', // TES-817: apply (a template onto the dashboard: replace or append); TES-586: write_note (the owner's name); TES-815: ask (ask_assistant: one chat turn, a question with an answer)
] as const

/** Verbs that say the same as a listed one: the name to use instead. */
export const TOOL_VERB_SYNONYMS: Record<string, string> = {
  save: 'upsert', put: 'set', change: 'update or set', modify: 'update', patch: 'update', remove: 'delete', erase: 'delete',
  fetch: 'get', show: 'get', find: 'list or search', new: 'create', make: 'create', dry: 'test', enable: 'set', disable: 'set',
  execute: 'run', trigger: 'run',
}

/**
 * Names without a noun, kept as they are: the four content verbs carry the names of the HTTP API's data routes and of
 * the permissions (`/data/query`, `/data/mutate`, `content:publish`), and `whoami` is what every agent tries first.
 * This list is closed: a new tool follows the rule.
 */
export const TOOL_NAME_EXCEPTIONS = ['query', 'mutate', 'publish', 'unpublish', 'whoami'] as const

/** What is wrong with a built-in tool's name, or null. */
export function toolNameProblem(name: string): string | null {
  if ((TOOL_NAME_EXCEPTIONS as readonly string[]).includes(name)) return null
  if (!/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(name)) return 'must be <verb>_<noun> in snake_case'
  const verb = name.slice(0, name.indexOf('_'))
  if (TOOL_VERB_SYNONYMS[verb]) return `starts with "${verb}"; use ${TOOL_VERB_SYNONYMS[verb]}`
  if (!(TOOL_VERBS as readonly string[]).includes(verb)) return `starts with "${verb}", which is not in TOOL_VERBS (src/mcp/naming.ts); use a listed verb, or add the verb when none fits`
  return null
}
