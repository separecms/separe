// TES-531: the section "ai" of a project's settings file: the AI settings (never a key), TES-551 the project's own
// instructions (`instructions`) and the built-in agents' name and switch (`agents`).
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { clone, isObj, stableStringify, type Obj } from '../lib/json.ts'
import { isInstanceAdminPrincipal } from '../content/project-settings.ts'
import { moduleEnabled, type ModuleName } from '../modules.ts'
import { INSTANCE_AI_FIELDS, PROJECT_AI_FIELDS, SUGGESTIONS_HINT, applyAiPatch } from '../ai/settings.ts'
import { projectAiSettings } from '../ai/access.ts'
import { bodyOfEntry, checkEntry, entryKey, portableInstructions, rowOfEntry, scopeOfEntry, type InstructionEntry } from '../ai/instructions/code.ts' // TES-551
import { saveInstruction } from '../ai/instructions/service.ts'
import { BUILTIN_AGENTS, MODULE_AGENTS, builtinAgent, hasFixedName, updateAgent, type BuiltinAgent } from '../ai/agents.ts'
import { deepMerge, fail, keysOf, leafChanges, moduleOff, pathOf, secretKeyIn, withoutSecrets, type Mods, type PlanOut, type SettingsFileSection } from './settings-file-section.ts'

/** TES-531: the AI settings the file carries (logRetentionDays is in "retention"; keys live in Server admin › AI). */
const AI_KEYS = [...INSTANCE_AI_FIELDS.filter((k) => k !== 'logRetentionDays'), ...PROJECT_AI_FIELDS] as string[]

/** The built-in agents the file carries: the core ones, and a module's (MODULE_AGENTS) while the module is on. */
const fileAgents = (app: App, projectId: string): BuiltinAgent[] => [...BUILTIN_AGENTS, ...(Object.entries(MODULE_AGENTS) as [keyof typeof MODULE_AGENTS, ModuleName][]).filter(([, m]) => moduleEnabled(app, m, projectId)).map(([slug]) => slug)]

/** TES-531: the AI settings without the log retention and the server's model detection, custom roles by name; null while AI is off. */
function exportableAi(app: App, projectId: string, o: { anyModule?: boolean } = {}): Obj | null {
  if (!o.anyModule && !moduleEnabled(app, 'ai', projectId)) return null
  const s = projectAiSettings(app, projectId) as unknown as Obj
  const out: Obj = Object.fromEntries(AI_KEYS.map((k) => [k, clone(s[k] ?? null)]))
  // A custom role's id means nothing in another project: its name travels (PATCH …/ai takes names too).
  out.roles = (Array.isArray(s.roles) ? s.roles as string[] : []).map((r) => (r.startsWith('rol_') ? app.identity.store.role(projectId, r)?.name ?? r : r))
  if (Array.isArray(out.models)) out.models = out.models.map((m) => (isObj(m) ? Object.fromEntries(Object.entries(m).filter(([k]) => k !== 'visionDetected')) : m))
  // TES-551: the built-in agents' switch, the assistant's name (TES-966: the others' are fixed), and the project's own instructions.
  // TES-819: a module's built-in agent (digest) while its module is on, as Settings › AI › Agents lists it.
  out.agents = Object.fromEntries(fileAgents(app, projectId).map((slug) => { const a = builtinAgent(app, projectId, slug); return [slug, { ...(hasFixedName(a) ? {} : { name: a.name }), enabled: a.enabled }] }))
  out.instructions = portableInstructions(app, projectId)
  return withoutSecrets(out)
}

/** AI settings: merged, sent per changed key (PATCH …/ai); some keys need an instance admin. */
function planAi(app: App, projectId: string, whole: unknown, base: string, principal: Principal | undefined, newRoles: Set<string>, mods: Mods, out: PlanOut) {
  if (whole === undefined || !isObj(whole)) return
  const { instructions, agents, ...file } = whole
  planInstructions(app, projectId, instructions, base, principal, mods, out)
  planAgents(app, projectId, agents, base, principal, mods, out)
  const { instructions: _i, agents: _a, ...current } = exportableAi(app, projectId, { anyModule: true })!
  const before = out.problems.length
  if ('logRetentionDays' in file) out.problems.push({ path: 'ai.logRetentionDays', code: 'unknown_key', message: 'ai.logRetentionDays is a retention value', hint: 'Set it in the "retention" section of the file: { "retention": { "ai": 90 } }' })
  if ('suggestions' in file) out.problems.push({ path: 'ai.suggestions', code: 'unknown_key', message: 'ai.suggestions is not an AI setting: there are no rules for agent suggestions', hint: SUGGESTIONS_HINT }) // TES-965
  keysOf(Object.fromEntries(Object.entries(file).filter(([k]) => k !== 'logRetentionDays' && k !== 'suggestions')), AI_KEYS, 'ai', out.problems, `AI settings in the file: ${AI_KEYS.join(', ')} (provider keys stay in Server admin › AI)`)
  const secret = secretKeyIn(file)
  if (secret) out.problems.push({ path: 'ai', code: 'secret_in_file', message: `The AI settings hold a secret (${secret})`, hint: 'Provider keys belong to the connections of Server admin › AI; remove it from the file' })
  if (out.problems.length > before) return
  const leaf = leafChanges(current, file)
  if (!leaf.length) return
  if (!mods.after('ai')) { out.problems.push({ path: 'ai', ...moduleOff('ai', 'the "ai" section', mods) }); return }
  for (const c of leaf) out.changes.push({ section: 'ai', path: `ai.${pathOf(c.parts)}`, action: c.to === null ? 'clear' : 'set', from: c.from, to: c.to })
  const merged = deepMerge(current, file)
  const body: Obj = Object.fromEntries([...new Set(leaf.map((c) => c.parts[0]))].map((k) => [k, k in merged ? merged[k] : null]))
  try {
    // Roles the same push creates do not exist yet: they are checked by the roles section and resolved when this step runs.
    const check = Array.isArray(body.roles) ? { ...body, roles: (body.roles as unknown[]).filter((r) => !newRoles.has(r as string)) } : body
    applyAiPatch(app, projectId, projectAiSettings(app, projectId), check, { instanceAdmin: !!principal && isInstanceAdminPrincipal(principal as never), projectAdmin: true })
  } catch (e) { fail(out.problems, 'ai', e); return }
  out.steps.push({ label: 'ai', method: 'PATCH', path: `${base}/ai`, body })
}

/**
 * TES-551: the project's own instructions, matched by level, dataset or agent and slug: new ones are created, changed
 * ones get a new version (each checked with the service's dry run: the budget, a locked inherited one). Push never
 * deletes an instruction (like roles and webhooks).
 */
function planInstructions(app: App, projectId: string, file: unknown, base: string, principal: Principal | undefined, mods: Mods, out: PlanOut) {
  if (file === undefined || file === null) return
  if (!Array.isArray(file)) { out.problems.push({ path: 'ai.instructions', code: 'invalid', message: 'ai.instructions must be a list of instructions', hint: 'Pull the file to see the shape: separe pull settings' }); return }
  const seen = new Set<string>()
  const steps: PlanOut['steps'] = []
  for (const [n, raw] of file.entries()) {
    const at = `ai.instructions[${n}]`
    let e: InstructionEntry
    try { e = checkEntry(raw, at) } catch (x) { fail(out.problems, at, x); continue }
    const key = entryKey(e)
    if (seen.has(key)) { out.problems.push({ path: at, code: 'duplicate', message: `${key} is listed twice` }); continue }
    seen.add(key)
    let prev
    try { prev = rowOfEntry(app, projectId, e) } catch (x) { fail(out.problems, at, x); continue }
    const want = bodyOfEntry(e)
    const have = prev ? { slug: prev.slug, title: prev.title, description: prev.description, body: prev.body, activation: prev.activation, appliesTo: prev.appliesTo, replaces: prev.replaces, enabled: prev.enabled } : null
    if (have && stableStringify(have) === stableStringify(want)) continue
    try {
      saveInstruction(app, { actor: principal, principal: principal ?? { kind: 'anonymous' } as Principal }, scopeOfEntry(app, projectId, e), want, prev?.id ?? null, { dryRun: true })
    } catch (x) { fail(out.problems, at, x); continue }
    out.changes.push({ section: 'ai', path: `ai.instructions["${key}"]`, action: prev ? 'update' : 'create', ...(have ? { from: have } : {}), to: want })
    const body = { ...want, level: e.level, ...(e.dataset ? { dataset: e.dataset } : {}), ...(e.agent ? { agent: e.agent } : {}) }
    steps.push(prev ? { label: `ai.instructions["${key}"]`, method: 'PUT', path: `${base}/ai/instructions/${encodeURIComponent(prev.id)}`, body: want }
      : { label: `ai.instructions["${key}"]`, method: 'POST', path: `${base}/ai/instructions`, body })
  }
  if (steps.length && !mods.after('ai')) { out.problems.push({ path: 'ai.instructions', ...moduleOff('ai', 'ai.instructions', mods) }); return }
  out.steps.push(...steps)
}

/** TES-551: the built-in agents' name and switch (PUT …/ai/agents/<slug>). */
function planAgents(app: App, projectId: string, file: unknown, base: string, principal: Principal | undefined, mods: Mods, out: PlanOut) {
  if (file === undefined || file === null) return
  if (!isObj(file)) { out.problems.push({ path: 'ai.agents', code: 'invalid', message: 'ai.agents must be { "assistant": { name?, enabled? }, "actions": { … }, "digest": { … }, "craft": { … } }' }); return }
  const known = [...BUILTIN_AGENTS, ...Object.keys(MODULE_AGENTS)]
  for (const [slug, v] of Object.entries(file)) {
    const at = `ai.agents.${slug}`
    if (!known.includes(slug)) { out.problems.push({ path: at, code: 'unknown_key', message: `${slug} is not a built-in agent`, hint: `Agents in the file: ${known.join(', ')} (digest with the notifications module, craft with the craft module)` }); continue }
    // TES-819: a module's agent (digest) needs its module on in the project after the push.
    const module = (MODULE_AGENTS as Record<string, ModuleName>)[slug]
    if (module && !mods.after(module)) { out.problems.push({ path: at, ...moduleOff(module, at, mods) }); continue }
    if (!isObj(v)) { out.problems.push({ path: at, code: 'invalid', message: `${at} must be { name?, enabled? }` }); continue }
    const extra = Object.keys(v).find((k) => k !== 'name' && k !== 'enabled')
    if (extra) { out.problems.push({ path: `${at}.${extra}`, code: 'unknown_key', message: `${extra} is not an agent setting of the file`, hint: 'The file carries name and enabled' }); continue }
    const a = builtinAgent(app, projectId, slug as never)
    try {
      const access = principal ? app.identity.access(principal, projectId) : null
      const r = access ? updateAgent(app, access, slug, v, { dryRun: true }) : { changed: Object.keys(v).filter((k) => (v as Obj)[k] !== (a as unknown as Obj)[k]) }
      if (!r.changed.length) continue
      for (const k of r.changed) out.changes.push({ section: 'ai', path: `${at}.${k}`, action: 'set', from: (a as unknown as Obj)[k], to: (v as Obj)[k] })
    } catch (x) { fail(out.problems, at, x); continue }
    if (!mods.after('ai')) { out.problems.push({ path: at, ...moduleOff('ai', at, mods) }); continue }
    out.steps.push({ label: at, method: 'PUT', path: `${base}/ai/agents/${slug}`, body: v })
  }
}

export const AI_FILE_SECTION: SettingsFileSection = {
  key: 'ai', is: 'object', before: 'retention',
  export: (app, projectId) => exportableAi(app, projectId),
  plan: ({ app, projectId, value, base, principal, newRoles, mods, out }) => planAi(app, projectId, value, base, principal, newRoles, mods, out),
}
