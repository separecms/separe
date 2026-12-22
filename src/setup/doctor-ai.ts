// `separe doctor`, check ai (TES-339): the providers saved in Server admin › AI accept their keys.
import { describeStoredLlm, listTarget, llmFetch, plainSecrets as llmPlainSecrets, PROVIDER_INFO, readStoredLlm, storedLlmFrom, type StoredInstanceLlm } from '../ai/instance.ts'
import { listModels } from '../ai/models.ts'
import type { DoctorCheck } from './doctor.ts'

export const AI_CHECK: DoctorCheck = {
  id: 'ai',
  async run({ app, offline, fetch, setting, add }) {
    let stored: StoredInstanceLlm | null = null
    if (app) stored = readStoredLlm(app)
    else stored = storedLlmFrom(setting('instance.llm'))
    if (!stored || !stored.settings.models.length) { add('skip', 'No AI provider: AI actions, AI automation steps and AI plugins are off', { hint: 'An instance admin sets one up in Server admin › AI (docs/guides/ai.md)' }); return }
    const { summary, details } = describeStoredLlm(stored)
    if (offline) { add('skip', `${summary} (not verified: offline)`, { details }); return }
    let plain: ReturnType<typeof llmPlainSecrets>
    try { plain = llmPlainSecrets(stored.settings, stored.secrets) } catch (e) { add('fail', `${summary}: ${(e as Error).message}`, { hint: 'Enter the keys again in Server admin › AI', details }); return }
    // A free call per provider (its model list) proves the key and the base URL.
    const used = stored.settings.providers.filter((c) => stored.settings.models.some((m) => m.provider === c.id))
    const problems: { id: string; message: string; soft: boolean }[] = []
    for (const c of used) {
      try { await listModels(listTarget(c, plain[c.id]), { fetch: (u, i) => fetch ? fetch(String(u), i) : llmFetch(u, i), timeoutMs: 8000, fresh: true }) } catch (e) {
        const status = Number((e as { details?: { status?: number } }).details?.status ?? 0)
        problems.push({ id: c.id, message: `${c.label ?? PROVIDER_INFO[c.kind].label}: ${(e as Error).message}`, soft: status === 404 && c.kind === 'openai-compatible' })
      }
    }
    const hard = problems.filter((p) => !p.soft)
    if (hard.length) add('fail', `${summary}: ${hard.map((p) => p.message).join('; ')}`, { hint: 'Check the key and the base URL in Server admin › AI, then use Test connection', details })
    else if (problems.length) add('warn', `${summary}: ${problems.map((p) => p.message).join('; ')}`, { hint: 'Test connection in Server admin › AI makes a real call', details })
    else add('ok', `${summary}: ${used.length === 1 ? 'the provider accepted the key' : `${used.length} providers accepted their keys`}`, { details })
  },
}
