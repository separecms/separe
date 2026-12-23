// TES-819 (workstream 4): the optional AI summary that opens a digest (`aiSummary: { enabled: true }`, off by default).
//
//   - What: 2 to 4 sentences on the period, written by the project's model from that copy's rendered sections only
//     (wrapped with wrapData: the sections hold text other people wrote, so they are data, never instructions). The
//     model never reads more than the copy shows: a person's copy is rendered with their access, a target's as the
//     audience role.
//   - Cost: one call per distinct copy. A run hashes each copy's sections; copies with the same hash share one summary,
//     so a team with the same access costs one call. The run records its calls and their cost.
//   - Governance of a project digest, as the release summary's (src/ai/release-summary.ts): the AI module on, the
//     project allowed to use the server's models, the built-in `digest` agent on (its own switch: assertAgentEnabled),
//     the project's AI budget checked before each call against the call's estimate, every call in the AI log as feature
//     `digest`.
//   - An organization's or the server's digest (TES-819): organizations and the server have no AI settings, agents or
//     budget of their own, so the summary follows the assistant outside projects (TES-781): the server's models
//     (Server admin › AI), the AI module on at that level (an instance admin turns it off for an organization, an
//     organization administrator for theirs), no budget; every call is in the AI log without a project (with the
//     organization), as feature `digest`. It is off until an administrator of that level turns it on for the digest.
//   - Over budget or on any error the copy goes out without a summary, with one plain line in its place.
//   - Previews never call the model (the editor previews on every change): they show where the summary goes.
import { createHash } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { NO_WRITE_SCOPES } from '../auth/write-scope.ts' // TES-583
import { UNRESTRICTED } from '../auth/permissions.ts'
import type { ApiToken } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { aiProvider, aiStatus, projectAiSettings, recordAiUsage, serverAiProvider, serverAiRefusal } from '../ai/access.ts'
import { assertAgentEnabled, builtinAgent } from '../ai/agents.ts'
import { tightestBudget } from '../ai/budget.ts'
import { estimateCost } from '../ai/estimate.ts'
import { compile, singleShot } from '../ai/compiler.ts'
import { digestSummaryPlatform } from '../ai/platform.ts'
import { wrapData } from '../ai/assistant/prompt.ts'
import { digestMarkdown, type DigestSectionView } from './blocks.ts'
import type { StoredDigest } from './store.ts'
import type { DigestOwner } from './definition.ts'

/** What became of one copy's summary: the text, or the plain line that takes its place. */
export interface SummaryResult {
  /** The model's sentences (null when there is none). */
  text: string | null
  /** The plain line in its place (over budget, AI off, the agent off, an error); null with a text. */
  line: string | null
  /** For the history: `written`, or the line. */
  outcome: string
}

/** The most characters of facts one call sends (the sections of a digest are bounded already: ./blocks.ts). */
const MAX_FACTS = 12_000
/** The answer's size: about 80 words, with room. */
const EXPECTED_TOKENS = 160
const MAX_TOKENS = 600
const MAX_TEXT = 700

/** The plain lines a copy carries instead of a summary. */
export const NO_SUMMARY = {
  budget: (period: string) => `No summary this time: the AI budget for this ${period} is used up.`,
  agent: 'No summary this time: the Digest summaries agent is turned off in this project.',
  unavailable: 'No summary this time: AI is not available here right now.',
  error: 'No summary this time: the AI model did not answer.',
} as const
/** The editor's preview, which never calls the model. */
export const PREVIEW_SUMMARY = 'The AI summary goes here when the digest is sent: 2 to 4 sentences on this copy, written from its sections.'

/** The summary (or its plain line) as the first section of a copy. */
export function summarySection(s: { text: string | null; line: string | null } | null): DigestSectionView[] {
  const body = s?.text ?? s?.line
  return body ? [{ title: 'Summary', blocks: [{ kind: 'text', markdown: body }] }] : []
}

/** The model's text as one plain paragraph: no Markdown, no links or addresses, no control characters. */
export function cleanSummary(v: unknown): string {
  const t = String(v ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\bhttps?:\/\/\S+/gi, '').replace(/[*_`#[\]<>]/g, '').replace(/\s+/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim()
  return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT - 1).replace(/\s+\S*$/, '')}…` : t
}

/** The hash a run shares summaries by: the copy's sections as rendered. */
export const sectionsHash = (views: DigestSectionView[]) => createHash('sha256').update(JSON.stringify(views)).digest('hex')

/** The caller of the summary's model calls: the digest itself (the AI log names it), with no permissions. */
function digestAccess(d: Pick<StoredDigest, 'id' | 'projectId' | 'createdAt'> & { definition: { name: string } }): Access {
  const pid = d.projectId ?? ''
  const token: ApiToken = { id: `digest_${d.id}`, projectId: pid, label: `Digest “${d.definition.name}”`, prefix: '', role: null, permissions: [], datasets: [], createdBy: null, createdAt: d.createdAt, lastUsedAt: null, credential: 'project' }
  return { principal: { kind: 'token', token, via: 'digest' }, projectId: pid, perms: new Set(), datasets: [], types: UNRESTRICTED, writeScopes: NO_WRITE_SCOPES, author: token.id, agent: { kind: 'token', tokenId: token.id, label: token.label, via: 'digest' } }
}

/**
 * Can a place's digests have a summary now? For the editor: a project's AI module, models, budget and the Digest
 * summaries agent's switch; an organization's or the server's AI module and the server's models. Never throws.
 */
export function summaryStatus(app: App, o: Pick<DigestOwner, 'level' | 'projectId' | 'organizationId'>) {
  if (o.level !== 'project' || !o.projectId) {
    const err = serverAiRefusal(app, o.level === 'organization' ? o.organizationId : null)
    const hint = err?.code === 'module_disabled'
      ? (o.level === 'organization' ? 'The AI module is off for this organization: an instance admin or an administrator of the organization turns it on in its Modules & plugins' : 'An instance admin turns the AI module on in Server admin › Modules & plugins')
      : err?.hint ?? null
    return { available: !err, reason: err?.code ?? null, message: err?.message ?? null, hint, agentEnabled: true }
  }
  const projectId = o.projectId
  const st = aiStatus(app, digestAccess({ id: 'status', projectId, createdAt: new Date().toISOString(), definition: { name: 'status' } }), 'digest')
  let agentEnabled = false
  try { agentEnabled = builtinAgent(app, projectId, 'digest').enabled } catch { agentEnabled = false }
  return { available: st.canUse && agentEnabled, reason: !st.canUse ? st.reason : agentEnabled ? null : 'ai_agent_disabled', message: !st.canUse ? st.message : agentEnabled ? null : NO_SUMMARY.agent, hint: !st.canUse ? st.hint : agentEnabled ? null : 'A project admin turns the agent Digest summaries on in Settings › AI › Agents', agentEnabled }
}

/** The summaries of one run (or one test): each distinct copy once, with the run's calls and their cost. */
export class SummaryRun {
  app: App
  d: StoredDigest
  calls = 0
  usd = 0
  #cache = new Map<string, Promise<SummaryResult>>()
  constructor(app: App, d: StoredDigest) { this.app = app; this.d = d }

  /** Is a summary asked for this digest? */
  get wanted(): boolean { return this.d.definition.aiSummary?.enabled === true }

  /** The summary of a copy with these sections (null: none asked, or nothing to summarize). */
  async for(views: DigestSectionView[]): Promise<SummaryResult | null> {
    if (!this.wanted || !views.length) return null
    const key = sectionsHash(views)
    let p = this.#cache.get(key)
    if (!p) { p = this.#write(views); this.#cache.set(key, p) }
    return p
  }

  async #write(views: DigestSectionView[]): Promise<SummaryResult> {
    const { app, d } = this
    const project = d.level === 'project' && d.projectId ? app.admin.project(d.projectId) ?? null : null
    if (d.level === 'project' && !project) return off(NO_SUMMARY.unavailable)
    const access = digestAccess(d)
    let dataset: string | null = null
    if (project) { try { dataset = app.dataset(project, d.definition.dataset ?? undefined).name } catch { dataset = null } }
    try {
      // The gates first: the AI module, the project's permission to use the models, the budget, the agent's switch
      // (above projects: the AI module of that level and the server's models; serverAiProvider).
      const logged = { dataset, details: { digestId: d.id, digest: d.definition.name, sections: views.length } }
      const provider = project ? aiProvider(app, access, 'digest', logged) : serverAiProvider(app, d.level === 'organization' ? d.organizationId : null, access, 'digest', logged)
      const agent = project ? assertAgentEnabled(app, project.id, 'digest') : null
      const locale = project?.settings.i18n.defaultLanguage ?? 'en'
      const place = project ? `the Separe CMS project "${project.name}"` : d.level === 'organization' ? `the organization "${app.identity.orgs.get(d.organizationId!)?.name ?? 'an organization'}" on a Separe CMS server` : 'a Separe CMS server (its health, backups, storage and updates)'
      const { system, logDetails } = singleShot(compile({ app, project, surface: 'action', dataset, agent,
        platform: { text: digestSummaryPlatform({ place, digestName: d.definition.name, locale }) }, task: { locale } }))
      const facts = digestMarkdown({ heading: d.definition.name, sections: views }).slice(0, MAX_FACTS)
      const input = `Write the opening summary of this copy of the digest from its sections below.\n${wrapData(`digest:${d.id}`, facts)}`
      // A project's budget against this call's estimate: a call that would go over it is not made.
      if (project) {
        const pid = project.id
        const b = tightestBudget(app, pid, projectAiSettings(app, pid).budget)
        const est = estimateCost(app, pid, { inputChars: system.length + input.length, outputTokens: EXPECTED_TOKENS, maxOutputTokens: MAX_TOKENS, basis: 'digest summary: the copy\'s sections, about 80 words back' })
        const need = est.maxUsd ?? est.usd
        if (b && need !== null && need > b.remainingUsd) {
          const { error: err, state: st } = b
          recordAiUsage(app, { projectId: pid, access, feature: 'digest', dataset, status: 'budget', errorCode: err.code, errorMessage: `The digest summary is estimated at ${need.toFixed(4)} USD; ${b.organizationId ? 'less is left of the cap of the organization\'s AI connection' : `${b.remainingUsd.toFixed(4)} USD is left`}`, modelRequested: est.model, details: { digestId: d.id, estimatedCostUsd: need } })
          return off(NO_SUMMARY.budget(st.period))
        }
      }
      const r = await provider.complete({
        system, logDetails, maxTokens: MAX_TOKENS, input,
        jsonSchema: { type: 'object', additionalProperties: false, required: ['summary'], properties: { summary: { type: 'string', description: '2 to 4 plain sentences' } } },
      })
      this.calls++
      this.usd += typeof r.usage?.costUsd === 'number' ? r.usage.costUsd : 0
      const text = cleanSummary(isObj(r.output) ? r.output.summary : '')
      return text ? { text, line: null, outcome: 'written' } : off(NO_SUMMARY.error)
    } catch (e) {
      const code = e instanceof SepareError ? e.code : ''
      if (code === 'ai_budget_exceeded') return off(NO_SUMMARY.budget(String(((e as SepareError).details as { period?: string } | undefined)?.period ?? 'period')))
      if (code === 'ai_agent_disabled') return off(NO_SUMMARY.agent)
      if (['module_disabled', 'llm_not_configured', 'ai_disabled', 'ai_forbidden'].includes(code)) return off(NO_SUMMARY.unavailable)
      // A model error (logged by the governed provider): the copy goes out with the plain line.
      if (!(e instanceof SepareError)) console.error(`[separe] digest ${d.id} summary failed: ${(e as Error)?.message ?? e}`)
      return off(NO_SUMMARY.error)
    }
  }
}

const off = (line: string): SummaryResult => ({ text: null, line, outcome: line })
