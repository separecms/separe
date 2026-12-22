// `separe doctor`, check ai (TES-339): the providers saved in Server admin › AI, and in an organization's Connections
// (TES-864), accept their keys.
import { describeStoredLlm, listTarget, llmFetch, plainSecrets as llmPlainSecrets, PROVIDER_INFO, readStoredLlm, storedLlmFrom, type StoredInstanceLlm } from '../ai/instance.ts'
import { listModels } from '../ai/models.ts'
import type { DoctorCheck } from './doctor.ts'

type Run = Parameters<DoctorCheck['run']>[0]

/** One set of connections. `where`: the screen that has them; `org`: whose they are. An organization's refused key is a warning: the server works, and its administrators fix it. */
async function checkStored({ offline, fetch, add }: Pick<Run, 'offline' | 'fetch' | 'add'>, stored: StoredInstanceLlm, where: string, org?: string): Promise<void> {
  const { summary: main, details } = describeStoredLlm(stored)
  const summary = org ? main.replace(/^Server admin › AI/, `Organization ${org}`) : main
  const bad = org ? 'warn' : 'fail'
  if (offline) { add('skip', `${summary} (not verified: offline)`, { details }); return }
  let plain: ReturnType<typeof llmPlainSecrets>
  try { plain = llmPlainSecrets(stored.settings, stored.secrets) } catch (e) { add(bad, `${summary}: ${(e as Error).message}`, { hint: `Enter the keys again in ${where}`, details }); return }
  // A free call per provider (its model list) proves the key and the base URL.
  const used = stored.settings.providers.filter((c) => stored.settings.models.some((m) => m.provider === c.id))
  const problems = (await Promise.all(used.map(async (c) => {
    try { await listModels(listTarget(c, plain[c.id]), { fetch: (u, i) => fetch ? fetch(String(u), i) : llmFetch(u, i), timeoutMs: 8000, fresh: true }); return [] } catch (e) {
      const status = Number((e as { details?: { status?: number } }).details?.status ?? 0)
      return [{ message: `${c.label ?? PROVIDER_INFO[c.kind].label}: ${(e as Error).message}`, soft: status === 404 && c.kind === 'openai-compatible' }]
    }
  }))).flat()
  const hard = problems.filter((p) => !p.soft)
  if (hard.length) add(bad, `${summary}: ${hard.map((p) => p.message).join('; ')}`, { hint: `Check the key and the base URL in ${where}, then use Test connection`, details })
  else if (problems.length) add('warn', `${summary}: ${problems.map((p) => p.message).join('; ')}`, { hint: `Test connection in ${where} makes a real call`, details })
  else add('ok', `${summary}: ${used.length === 1 ? 'the provider accepted the key' : `${used.length} providers accepted their keys`}`, { details })
}

export const AI_CHECK: DoctorCheck = {
  id: 'ai',
  async run(ctx) {
    const { app, setting, add } = ctx
    // Organizations with connections of their own; without an App (the server is down) only the server's are read.
    const organizations = (app?.identity.orgs.list() ?? []).flatMap((o) => { const s = readStoredLlm(app!, o.id); return s?.settings.models.length ? [{ name: o.name, stored: s }] : [] })
    const stored = app ? readStoredLlm(app) : storedLlmFrom(setting('instance.llm'))
    if (stored?.settings.models.length) await checkStored(ctx, stored, 'Server admin › AI')
    else if (!organizations.length) add('skip', 'No AI provider: AI actions, AI automation steps and AI plugins are off', { hint: 'An instance admin sets one up in Server admin › AI (docs/guides/ai.md)' })
    for (const o of organizations) await checkStored(ctx, o.stored, 'Organization settings › AI', o.name)
  },
}
