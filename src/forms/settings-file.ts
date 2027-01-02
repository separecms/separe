// TES-531: the section "forms" of a project's settings file: the settings of each form, by form type.
import type { Principal } from '../auth/permissions.ts'
import { isInstanceAdminPrincipal } from '../content/project-settings.ts'
import type { App } from '../server/context.ts'
import { clone, isObj, type Obj } from '../lib/json.ts'
import { moduleEnabled } from '../modules.ts'
import { deepMerge, fail, keysOf, leafChanges, moduleOff, pathOf, secretKeyIn, type Mods, type PlanOut, type SettingsChange, type SettingsFileSection } from '../setup/settings-file-section.ts'
import { FORM_SETTING_KEYS, formSettings } from './settings.ts'
import { updateForm } from './create.ts'

/** TES-531: every form of the schema with its settings ({} when it has none); null while the forms module is off. */
function exportableForms(app: App, projectId: string, o: { anyModule?: boolean } = {}): Record<string, Obj> | null {
  if (!o.anyModule && !moduleEnabled(app, 'forms', projectId)) return null
  const out: Record<string, Obj> = {}
  for (const t of app.schemas.get(projectId).def.types) {
    if (t.type === 'document' && t.visibility === 'private' && t.form && !t.plugin) out[t.name] = clone(formSettings(app, projectId, t.name)) as Obj
  }
  return out
}

/** The current settings of a form with the notify defaults filled in (webhook and includeData are stored only when false). */
const withNotifyDefaults = (cur: Obj, want: Obj): Obj => (isObj(want.notify) ? { ...cur, notify: { webhook: true, includeData: true, ...(isObj(cur.notify) ? cur.notify : {}) } } : cur)

/** Form settings, by form type: merged into each form's settings, sent whole per setting (PATCH …/forms/:type). */
function planForms(app: App, projectId: string, file: unknown, base: string, principal: Principal | undefined, mods: Mods, out: PlanOut) {
  if (file === undefined || !isObj(file)) return
  const current = exportableForms(app, projectId, { anyModule: true })!
  const steps: PlanOut['steps'] = []
  const changes: SettingsChange[] = []
  for (const [type, v] of Object.entries(file)) {
    const at = `forms${pathOf([type]).startsWith('[') ? '' : '.'}${pathOf([type])}`
    if (!isObj(v)) { out.problems.push({ path: at, code: 'invalid', message: `${at} must be an object of form settings` }); continue }
    const before = out.problems.length
    keysOf(v, FORM_SETTING_KEYS as unknown as string[], at, out.problems, `Form settings: ${FORM_SETTING_KEYS.join(', ')} (the fields are schema)`)
    const secret = secretKeyIn(v, ['secretEnv'])
    if (secret) out.problems.push({ path: at, code: 'secret_in_file', message: `${at} holds a secret (${secret})`, hint: 'A captcha secret stays in an environment variable named by captcha.secretEnv; remove it from the file' })
    if (!(type in current)) { out.problems.push({ path: at, code: 'form_not_found', message: `No form "${type}" in this project`, hint: 'Deploy the form type first (its fields are schema: create_form or the schema), or remove it from the file' }); continue }
    if (out.problems.length > before) continue
    const cur = withNotifyDefaults(current[type], v)
    const leaf = leafChanges(cur, v)
    if (!leaf.length) continue
    for (const c of leaf) changes.push({ section: 'forms', path: `${at}.${pathOf(c.parts)}`, action: c.to === null ? 'clear' : 'set', from: c.from, to: c.to })
    // PATCH …/forms/:type replaces each setting it is sent: send the merged value of each changed one (null removes it).
    const merged = deepMerge(cur, v)
    const patch = Object.fromEntries([...new Set(leaf.map((c) => c.parts[0]))].map((k) => [k, k in merged ? merged[k] : null]))
    try { updateForm(app, projectId, type, patch as never, { userId: null, dryRun: true, envRefs: !principal || isInstanceAdminPrincipal(principal as never) }) } catch (e) { fail(out.problems, at, e); continue }
    steps.push({ label: at, method: 'PATCH', path: `${base}/forms/${encodeURIComponent(type)}`, body: patch })
  }
  if (!changes.length) return
  if (!mods.after('forms')) { out.problems.push({ path: 'forms', ...moduleOff('forms', 'the "forms" section', mods) }); return }
  out.changes.push(...changes)
  out.steps.push(...steps)
}

export const FORMS_FILE_SECTION: SettingsFileSection = {
  key: 'forms', is: 'object', before: 'retention',
  export: (app, projectId) => exportableForms(app, projectId),
  plan: ({ app, projectId, value, base, principal, mods, out }) => planForms(app, projectId, value, base, principal, mods, out),
}
