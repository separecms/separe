// C4 (TES-517): deploy hooks are webhooks. A preset fills in what a hosting provider's deploy hook needs, so a person
// (Studio › Settings › Webhooks) or an agent (POST /v1/projects/:pid/hooks { preset }) only gives the hook URL, or the
// repository and a token for GitHub. Fields the caller sends win over the preset's.
import { badRequest } from '../lib/errors.ts'

export const WEBHOOK_PRESET_IDS = ['vercel', 'netlify', 'cloudflare-pages', 'github-dispatch'] as const
export type WebhookPresetId = typeof WEBHOOK_PRESET_IDS[number]

/** Seconds a deploy hook waits for more changes before it sends (a burst of publishes is one deploy). */
export const PRESET_DEBOUNCE_SECONDS = 30
/** The longest debounce a webhook may have. */
export const MAX_DEBOUNCE_SECONDS = 3600
const GITHUB_REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const DEPLOY_EVENTS = ['published', 'unpublished', 'deleted']

interface Preset { title: string; host?: string; example: string }
export const WEBHOOK_PRESETS: Record<WebhookPresetId, Preset> = {
  vercel: { title: 'Vercel', host: 'api.vercel.com', example: 'https://api.vercel.com/v1/integrations/deploy/prj_…/…' },
  netlify: { title: 'Netlify', host: 'api.netlify.com', example: 'https://api.netlify.com/build_hooks/…' },
  'cloudflare-pages': { title: 'Cloudflare Pages', host: 'api.cloudflare.com', example: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/…' },
  'github-dispatch': { title: 'GitHub repository dispatch', example: '{ "repo": "acme/website", "token": "github_pat_…" }' },
}

/** A webhook body with its preset applied (`preset`, `repo`, `token` and `eventType` are consumed). Without a preset it is returned as is. */
export function applyPreset(b: Record<string, any>): Record<string, any> {
  if (b.preset === undefined || b.preset === null || b.preset === '') {
    for (const k of ['repo', 'token', 'eventType']) if (b[k] !== undefined) throw badRequest(`${k} is only read with preset "github-dispatch"`, { preset: 'github-dispatch', repo: 'acme/website', token: 'github_pat_…' })
    return b
  }
  const id = b.preset as WebhookPresetId
  const p = WEBHOOK_PRESETS[id]
  if (!p) throw badRequest(`Unknown webhook preset ${JSON.stringify(b.preset)}`, { presets: WEBHOOK_PRESET_IDS }, `Use one of ${WEBHOOK_PRESET_IDS.join(', ')}, or leave preset out and set url, headers and projection yourself`)
  const { preset: _p, repo, token, eventType, ...rest } = b
  const base = { name: p.title, events: DEPLOY_EVENTS, debounceSeconds: PRESET_DEBOUNCE_SECONDS }
  if (id !== 'github-dispatch') {
    let host = ''
    try { host = new URL(String(rest.url)).host } catch { /* checked below */ }
    if (host !== p.host) throw badRequest(`A ${p.title} deploy hook URL starts with https://${p.host}/`, { preset: id, url: p.example }, `Copy the deploy hook URL from the ${p.title} project settings`)
    return { ...base, ...rest }
  }
  if (typeof repo !== 'string' || !GITHUB_REPO.test(repo)) throw badRequest('repo must be "owner/name" of the GitHub repository whose workflow runs on repository_dispatch', { preset: id, repo: 'acme/website', token: 'github_pat_…' }, 'Pass repo: "owner/name"')
  if (typeof token !== 'string' || token.length < 10 || /[\r\n\s]/.test(token)) throw badRequest('token must be a GitHub token that may write to the repository (a fine-grained token with Contents: write)', { preset: id, repo, token: 'github_pat_…' }, 'Create a fine-grained token on GitHub (Settings › Developer settings) for this repository with Contents: read and write')
  const event = eventType === undefined ? 'separe_publish' : String(eventType)
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(event)) throw badRequest('eventType must be letters, digits, dot, dash or underscore (the event_type the workflow listens to)', { eventType: 'separe_publish' })
  return {
    ...base,
    url: `https://api.github.com/repos/${repo}/dispatches`,
    projection: `{"event_type": ${JSON.stringify(event)}, "client_payload": {"_id": _id, "_type": _type}}`,
    ...rest,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(rest.headers ?? {}) },
  }
}

/** debounceSeconds of a webhook body: undefined (not given) or a whole number of seconds from 0 to MAX_DEBOUNCE_SECONDS. */
export function checkDebounce(v: unknown): number | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_DEBOUNCE_SECONDS) throw badRequest(`debounceSeconds must be a whole number from 0 to ${MAX_DEBOUNCE_SECONDS}`, { debounceSeconds: PRESET_DEBOUNCE_SECONDS })
  return v
}
