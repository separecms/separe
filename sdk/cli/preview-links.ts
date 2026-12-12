// SPDX-License-Identifier: MIT

// TES-561: `separe preview-links list | create | extend | revoke`: links that show a draft or a release to someone
// without an account (the preview_links module). Remote over HTTP (/v1/projects/:projectId/preview-links, a token with
// preview:share: editor, developer or admin) or local on this machine's data directory, as the instance admin (the
// same routes, run in-process). docs/guides/preview-links.md#the-cli
import { parseArgs, refuseFlags, str, list, numberFlag } from './args.ts'
import type { App } from '../../src/server/context.ts'
import { CliError, printError, formatHelp, say, printTable } from './tty.ts'
import { apiTarget, loadSiteConfig, type CliApi } from './remote.ts'

export const PREVIEW_LINKS_SUBCOMMANDS = ['list', 'create', 'extend', 'revoke']
/** The flags of some subcommands only (refuseFlags). */
const FLAGS: Record<string, string[]> = {
  document: ['list', 'create'], release: ['list', 'create'], dataset: ['list', 'create'], status: ['list'], search: ['list'],
  label: ['create', 'extend'], days: ['create', 'extend'], 'expires-at': ['create', 'extend'], 'dry-run': ['revoke'],
}

const HELP = `Preview links (the preview_links module)

  separe preview-links list [--document <id> | --release <id>] [--status active,expiring,expired,revoked,suspended]
                            [--search <text>] [--dataset <name>] [--json]
  separe preview-links create --document <id> | --release <id> [--label <for whom>] [--days <n> | --expires-at <ISO time>]
                              [--dataset <name>] [--json]
  separe preview-links extend <id> --days <n> | --expires-at <ISO time> [--label <for whom>] [--json]
  separe preview-links revoke <id> [<id> …] [--dry-run] [--json]

  create prints the link. Without SEPARE_SECRET_KEY on the server it is shown once: copy it then.
  --days counts from now and stays within the project's longest expiry (30 days unless changed); without it a new
  link gets the project's default (7 days). extend also revives an expired link, at the same address.
  revoke turns links off for good, all or none (up to 200); --dry-run shows them without revoking.

Target: --url <cms> --project <id> --token <token with preview:share> (else the api block of separe.config.*, then SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_TOKEN)
        or local: --project <id> on this machine's data directory (as the instance admin).`

interface Link {
  id: string
  dataset: string
  target: { kind: 'document' | 'release'; id: string; type: string | null; title: string }
  label: string
  status: string
  createdBy: { name: string }
  createdAt: string
  expiresAt: string
  lastOpenedAt: string | null
  openCount: number
  url: string | null
  urlState: 'available' | 'not_stored' | 'not_yours'
}

const TOKEN_HINT = 'Preview links need a token with preview:share (the role editor, developer or admin): pass --token, or set SEPARE_TOKEN'
const STATUS_LABEL: Record<string, string> = { active: 'active', expiring: 'expires soon', expired: 'expired', revoked: 'revoked', suspended: 'creator lost access' }

/** "2026-12-17 09:00 UTC" */
const when = (iso: string | null) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : 'never')
const what = (l: Link) => `${l.target.kind === 'release' ? 'release' : l.target.type ?? 'document'} "${l.target.title || l.target.id}"`

export async function previewLinksCli(argv: string[], print: (line: string) => void = say, deps: { app?: App; fetch?: (url: string, init?: RequestInit) => Promise<Response>; cwd?: string } = {}): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      url: { type: 'string' }, project: { type: 'string' }, token: { type: 'string' }, config: { type: 'string' }, dataset: { type: 'string' },
      document: { type: 'string' }, release: { type: 'string' }, label: { type: 'string' }, days: { type: 'string' }, 'expires-at': { type: 'string' },
      status: { type: 'string' }, search: { type: 'string' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } })
  } catch (e) { printError(e, { print }); return 1 }
  const { values: v, positionals } = parsed
  const [sub, ...ids] = positionals
  if (v.help || !sub) { print(formatHelp(HELP)); return v.help ? 0 : 1 }
  if (!PREVIEW_LINKS_SUBCOMMANDS.includes(sub)) { printError(new CliError(`Unknown command: separe preview-links ${sub}`, { code: 'unknown_command', hint: `separe preview-links --help shows the subcommands and options` }), { print }); return 1 }
  let api: CliApi | undefined
  try {
    refuseFlags(v, 'preview-links', sub, FLAGS)
    if (sub !== 'extend' && sub !== 'revoke' && ids.length) throw new CliError(`separe preview-links ${sub} takes no id`, { code: 'bad_request', hint: sub === 'create' ? 'Pass --document <id> or --release <id>' : 'Filter with --document <id> or --release <id>' })
    if (str(v.document) && str(v.release)) throw new CliError('Pass --document or --release, not both', { code: 'bad_request', hint: 'A link shows one document, or the documents of one release' })
    const days = numberFlag(v.days, '--days', { min: 1, max: 365 })
    if (days !== undefined && str(v['expires-at'])) throw new CliError('Pass --days or --expires-at, not both', { code: 'bad_request', hint: '--days counts from now; --expires-at takes an ISO 8601 time such as 2026-12-31T17:00:00Z' })
    const expiry = { ...(days !== undefined ? { expiresInDays: days } : {}), ...(str(v['expires-at']) ? { expiresAt: str(v['expires-at']) } : {}) }

    api = await apiTarget(v, await loadSiteConfig(v, deps.cwd ?? process.cwd()), deps, { tokenHint: TOKEN_HINT, command: `separe preview-links ${sub}` })
    const target = api

    if (sub === 'list') {
      const statuses = list(v.status)
      const links: Link[] = []
      for (let page = 1; ; page++) {
        const r = await target.call<{ links: Link[]; pages: number }>('GET', '/preview-links', undefined, {
          dataset: str(v.dataset), document: str(v.document), release: str(v.release), status: statuses?.join(','), q: str(v.search), page, pageSize: 500,
        })
        links.push(...r.links)
        if (page >= r.pages) break
      }
      if (v.json) { print(JSON.stringify(links, null, 2)); return 0 }
      if (!links.length) { print(`No preview links in ${target.label}${statuses || v.document || v.release || v.search ? ' that match' : ''}`); return 0 }
      // TES-811: one table, the status in the status colours (active green, expiring yellow, expired muted, revoked red)
      printTable(links.map((l) => [l.id, l.status === 'expiring' ? 'expiring' : STATUS_LABEL[l.status] ?? l.status, `${what(l)}${l.label ? `, for ${l.label}` : ''}`, when(l.expiresAt).slice(0, 16),
        l.openCount ? `${l.openCount}×` : '–', `${l.createdBy.name}${l.dataset !== 'production' ? ` · ${l.dataset}` : ''}`]), { header: ['ID', 'STATUS', 'LINK TO', 'EXPIRES', 'OPENED', 'BY'], status: [1], print })
      return 0
    }

    if (sub === 'create') {
      if (!str(v.document) && !str(v.release)) throw new CliError('Say what to share: --document <id> or --release <id>', { code: 'bad_request', hint: 'separe documents query \'*[_type == "post"]{_id, title}\' finds document ids; the Studio\'s Releases screen shows release ids' })
      const body = {
        ...(str(v.document) ? { document: str(v.document) } : { release: str(v.release) }),
        ...(str(v.dataset) ? { dataset: str(v.dataset) } : {}),
        ...(str(v.label) ? { label: str(v.label) } : {}),
        ...expiry,
      }
      const r = await target.call<{ link: Link; url: string; shownOnce: boolean }>('POST', '/preview-links', body)
      if (v.json) { print(JSON.stringify(r, null, 2)); return 0 }
      print(`✓ Preview link to ${what(r.link)}${r.link.label ? ` for ${r.link.label}` : ''}, valid until ${when(r.link.expiresAt)}`)
      print(`  ${r.url}`)
      print(r.shownOnce
        ? '  Shown once: this server does not keep links (no SEPARE_SECRET_KEY). Copy it now; if it is lost, revoke it and make a new one.'
        : '  separe preview-links list shows it again.')
      print(`  id ${r.link.id} (separe preview-links revoke ${r.link.id} turns it off)`)
      return 0
    }

    if (!ids.length) throw new CliError(`Usage: separe preview-links ${sub} <id>${sub === 'revoke' ? ' [<id> …]' : ' --days <n>'}`, { code: 'bad_request', hint: 'separe preview-links list shows the links and their ids (plk_…)' })

    if (sub === 'extend') {
      if (ids.length > 1) throw new CliError('separe preview-links extend takes one id', { code: 'bad_request', hint: 'Extend each link with its own command' })
      if (!Object.keys(expiry).length) throw new CliError('Say until when: --days <n> or --expires-at <ISO time>', { code: 'bad_request', hint: '--days 7 makes the link valid for 7 days from now, within the project\'s longest expiry' })
      const r = await target.call<{ link: Link }>('PATCH', `/preview-links/${encodeURIComponent(ids[0])}`, { ...expiry, ...(str(v.label) ? { label: str(v.label) } : {}) })
      if (v.json) { print(JSON.stringify(r.link, null, 2)); return 0 }
      print(`✓ ${r.link.id} to ${what(r.link)} is valid until ${when(r.link.expiresAt)} (${STATUS_LABEL[r.link.status] ?? r.link.status})`)
      return 0
    }

    // revoke
    const unique = [...new Set(ids)]
    if (unique.length > 200) throw new CliError('revoke takes up to 200 ids at once', { code: 'bad_request', hint: 'Revoke them in batches of 200' })
    if (v['dry-run']) {
      const links: Link[] = []
      for (const id of unique) links.push((await target.call<{ link: Link }>('GET', `/preview-links/${encodeURIComponent(id)}`)).link)
      if (v.json) { print(JSON.stringify({ dryRun: true, revoked: links.length, links }, null, 2)); return 0 }
      print(`Would revoke ${links.length} link${links.length === 1 ? '' : 's'} (dry run, nothing changed):`)
      for (const l of links) print(`  ${l.id}  ${what(l)}${l.label ? `, for ${l.label}` : ''} (${STATUS_LABEL[l.status] ?? l.status})`)
      return 0
    }
    const r = await target.call<{ revoked: number; links: Link[] }>('POST', '/preview-links/revoke', { ids: unique })
    if (v.json) { print(JSON.stringify(r, null, 2)); return 0 }
    print(`✓ Revoked ${r.revoked} link${r.revoked === 1 ? '' : 's'}: ${r.links.map((l) => `${l.id} (${what(l)})`).join(', ')}`)
    return 0
  } catch (e) {
    printError(e, { print })
    return 1
  } finally {
    api?.close()
  }
}
