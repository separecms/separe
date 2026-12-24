// SPDX-License-Identifier: MIT

// TES-819: `separe digest list | preview | send`: scheduled email digests, of a project (default),
// an organization (--org <id>) or the server (--instance, an instance admin). Remote over HTTP (/v1/projects/:id/digests,
// /v1/organizations/:oid/digests, /v1/instance/digests) with an admin token, or local on this machine's data directory
// as the instance admin. The routes decide who may (project admins, organization administrators, instance admins).
import { parseArgs } from './args.ts'
import type { App } from '../../src/server/context.ts'
import { CliError, FAIL_GLYPH, minute, plural, printError, printTable, say } from './tty.ts'
import { apiTarget, loadSiteConfig, type CliApi } from './remote.ts'
import { helpText } from './help.ts'

export const DIGEST_SUBCOMMANDS = ['list', 'preview', 'send']

interface Digest {
  id: string; name: string; enabled: boolean; paused?: boolean; nextRunAt: string | null; scheduleLabel?: string
  sections: { source: string }[]; lastRun?: { at: string; sent: number } | null
}
interface Pause { level: string; until: string | null }

export async function digestCli(argv: string[], print: (line: string) => void = say, deps: { app?: App; fetch?: (url: string, init?: RequestInit) => Promise<Response>; cwd?: string; error?: (line: string) => void } = {}): Promise<number> {
  const error = deps.error ? { print: deps.error } : {} // default: standard error
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' },
      org: { type: 'string' }, instance: { type: 'boolean' }, as: { type: 'string' }, html: { type: 'boolean' },
      'dry-run': { type: 'boolean' }, yes: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, error); return 1 }
  const { values: v, positionals } = parsed
  const [sub, id] = positionals
  if (v.help || !sub) { print(helpText('digest')); return v.help ? 0 : 1 }
  if (!DIGEST_SUBCOMMANDS.includes(sub)) { printError(new CliError(`Unknown command: separe digest ${sub}`, { code: 'unknown_command', hint: 'separe digest --help shows the subcommands and options' }), error); return 1 }
  let api: CliApi | undefined
  try {
    if (v.org && v.instance) throw new CliError('Choose one: --org <id> or --instance', { code: 'bad_request', hint: 'Without either: the project\'s digests' })
    api = await apiTarget(v, await loadSiteConfig(v, deps.cwd ?? process.cwd()), deps, { tokenHint: 'Digests need an admin token of the project (an organization administrator for --org, an instance admin for --instance)', command: `separe digest ${sub}` })
    const base = v.instance ? '/v1/instance' : v.org ? `/v1/organizations/${encodeURIComponent(v.org)}` : `/v1/projects/${encodeURIComponent(api.project)}`
    const where = v.instance ? 'the server' : v.org ? `organization ${v.org}` : api.label
    const req = <T>(method: string, path: string, body?: unknown, query?: Record<string, string | number | undefined>) => api!.request<T>(method, `${base}${path}`, body, query)

    if (sub === 'list') {
      const r = await req<{ digests: Digest[]; pause?: { effective: Pause | null } }>('GET', '/digests')
      if (v.json) { print(JSON.stringify(r, null, 2)); return 0 }
      const pause = r.pause?.effective
      if (pause) print(`Paused: every digest of the ${pause.level === 'instance' ? 'server' : pause.level}${pause.until ? ` until ${pause.until}` : ''}`)
      if (!r.digests.length) { print(`No digests in ${where}`); return 0 }
      printTable(r.digests.map((d) => [!d.enabled ? 'off' : d.paused ? 'paused' : 'on', d.name, String(d.sections.length), d.enabled && !d.paused && d.nextRunAt ? `${minute(d.nextRunAt)} UTC` : '-', d.id]),
        { header: ['STATE', 'NAME', 'SECTIONS', 'NEXT RUN', 'ID'], status: [0], print })
      return 0
    }
    if (!id) throw new CliError(`Usage: separe digest ${sub} <id>`, { code: 'bad_request', hint: 'separe digest list shows the digests and their ids' })

    if (sub === 'preview') {
      const r = await req<{ subject: string; markdown: string; html: string; period: { text?: string }; sections: { title: string; outcome: string }[]; as?: { email: string } | null; recipients?: unknown[] }>(
        'POST', `/digests/${encodeURIComponent(id)}/preview`, v.as ? { as: v.as } : {})
      if (v.json) { print(JSON.stringify(r, null, 2)); return 0 }
      if (v.html) { print(r.html); return 0 }
      print(`Subject: ${r.subject}`)
      if (r.as?.email) print(`As:      ${r.as.email}`)
      if (r.period?.text) print(`Period:  ${r.period.text}`)
      print(`Sections: ${r.sections.map((s) => `${s.title} (${s.outcome})`).join(', ')}`)
      print('')
      print(r.markdown)
      return 0
    }

    // send: a dry run names who would get it; a real send mails every recipient, so it asks for --yes.
    const dryRun = !!v['dry-run']
    if (!dryRun && !v.yes) throw new CliError(`separe digest send mails every recipient of ${id} now`, { code: 'confirmation_required', hint: `Check first with separe digest send ${id} --dry-run, then add --yes` })
    const r = await req<{ dryRun?: boolean; wouldSend?: number; recipients?: { email: string; outcome: string }[]; run?: { sent: number; skipped: number; failed: number } }>(
      'POST', `/digests/${encodeURIComponent(id)}/send`, { dryRun })
    if (v.json) { print(JSON.stringify(r, null, 2)); return 0 }
    if (dryRun) {
      if (r.recipients?.length) { printTable(r.recipients.map((x) => [x.email, x.outcome]), { header: ['RECIPIENT', 'OUTCOME'], print }); print('') }
      print(`Dry run: would send ${plural(r.wouldSend, 'email')}`)
      return 0
    }
    print(`${r.run?.failed ? FAIL_GLYPH : '✓'} Sent ${plural(r.run?.sent, 'email')}${r.run?.skipped ? `, skipped ${r.run.skipped}` : ''}${r.run?.failed ? `, failed ${r.run.failed}` : ''}`)
    return r.run?.failed ? 1 : 0
  } catch (e) {
    printError(e, { ...error, json: !!v.json })
    return 1
  } finally {
    api?.close()
  }
}
