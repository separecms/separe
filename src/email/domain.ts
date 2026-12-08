// WS-N: sender domain check with node:dns: SPF (RFC 7208), DKIM (RFC 6376) and DMARC (RFC 7489), in plain language.
// Gmail and Yahoo expect SPF and DKIM from every sender and DMARC from bulk senders (internal/email.md §1).
import { Resolver } from 'node:dns/promises'
import { SepareError } from '../lib/errors.ts'

export type CheckStatus = 'pass' | 'warn' | 'fail'
interface DomainCheckItem { id: 'spf' | 'dkim' | 'dmarc'; status: CheckStatus; summary: string; records: string[]; hint?: string; selector?: string }
export interface DomainCheck { domain: string; status: CheckStatus; checks: DomainCheckItem[]; checkedAt: string }

/** What a provider puts in SPF and the DKIM selectors it uses (when they are fixed names). */
const PROVIDER_DNS: Record<string, { spf?: string; spfNote?: string; selectors: string[] }> = {
  resend: { selectors: ['resend'], spfNote: 'Resend sends from a "send." subdomain; its SPF record lives there (send.<domain>), so the root record need not mention Resend.' },
  postmark: { spf: 'spf.mtasv.net', selectors: [], spfNote: 'Postmark uses its own Return-Path domain by default; SPF on your domain matters once you set a custom Return-Path.' },
  ses: { spf: 'amazonses.com', selectors: [], spfNote: 'SES uses amazonses.com as MAIL FROM unless you configure a custom MAIL FROM domain.' },
  mailgun: { spf: 'mailgun.org', selectors: ['smtp', 'mx', 'k1', 'krs', 'pic', 'mailo'] },
  sendgrid: { spf: 'sendgrid.net', selectors: ['s1', 's2'] },
  brevo: { spf: 'brevo.com', selectors: ['mail', 'brevo1', 'brevo2'] },
}
const COMMON_SELECTORS = ['default', 'selector1', 'selector2', 'google', 'k1', 's1', 's2', 'mail', 'dkim', 'resend', 'smtp']

type TxtResolver = (name: string) => Promise<string[][]>
function defaultResolver(): TxtResolver {
  const r = new Resolver({ timeout: 3000, tries: 2 })
  return (name) => r.resolveTxt(name)
}
async function txt(resolve: TxtResolver, name: string): Promise<string[] | null> {
  try { return (await resolve(name)).map((parts) => parts.join('')) } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'ENOTFOUND' || code === 'ENODATA' || code === 'NXDOMAIN') return []
    return null // a lookup error (timeout, SERVFAIL): unknown
  }
}

export function domainOf(address: string | null | undefined): string | null {
  const m = /@([^>\s]+)>?\s*$/.exec(address ?? '')
  return m ? m[1].toLowerCase() : null
}

export async function checkDomain(domainIn: string, o: { provider?: string; selector?: string | null; resolve?: TxtResolver; now?: Date } = {}): Promise<DomainCheck> {
  const domain = domainIn.trim().toLowerCase().replace(/\.$/, '')
  if (!/^(?=.{1,253}$)([a-z0-9](-?[a-z0-9])*\.)+[a-z]{2,63}$/.test(domain)) throw new SepareError(422, 'invalid_domain', `${JSON.stringify(domainIn)} is not a domain name`, { hint: 'Pass the domain of the From address, e.g. example.com' })
  const selector = o.selector?.trim() || null
  if (selector && !/^(?=.{1,63}$)[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(selector)) throw new SepareError(400, 'bad_request', `${JSON.stringify(o.selector)} is not a DKIM selector`, { hint: 'A selector is a DNS label such as resend, s1 or google' })
  o = { ...o, selector }
  const resolve = o.resolve ?? defaultResolver()
  const p = PROVIDER_DNS[o.provider ?? ''] ?? { selectors: [] }
  const checks: DomainCheckItem[] = []

  // SPF
  const root = await txt(resolve, domain)
  const spf = (root ?? []).filter((r) => /^v=spf1(\s|$)/i.test(r))
  if (root === null) checks.push({ id: 'spf', status: 'warn', summary: 'The DNS lookup failed, so SPF could not be checked.', records: [], hint: 'Try again in a moment' })
  else if (!spf.length) checks.push({ id: 'spf', status: 'fail', summary: `${domain} has no SPF record, so receivers cannot tell which servers may send its mail.`, records: [], hint: `Add a TXT record on ${domain}: "v=spf1 ${p.spf ? `include:${p.spf} ` : ''}~all" (your provider's dashboard shows the exact value)` })
  else if (spf.length > 1) checks.push({ id: 'spf', status: 'fail', summary: `${domain} has ${spf.length} SPF records; only one is allowed, so receivers treat SPF as broken.`, records: spf, hint: 'Merge them into one record with several include: parts' })
  else if (p.spf && !spf[0].toLowerCase().includes(p.spf)) checks.push({ id: 'spf', status: 'warn', summary: `The SPF record does not mention ${p.spf}.${p.spfNote ? ` ${p.spfNote}` : ''}`, records: spf, hint: `If your provider sends with your domain as MAIL FROM, add include:${p.spf}` })
  else {
    const ends = /[-~]all\b/i.test(spf[0])
    const note = p.spfNote && !p.spf ? ` ${p.spfNote}` : ''
    checks.push({ id: 'spf', status: ends ? 'pass' : 'warn', summary: (ends ? 'SPF is set up.' : 'SPF is set up but ends without ~all or -all, so it does not say what to do with other senders.') + note, records: spf, ...(ends ? {} : { hint: 'End the record with ~all (soft fail) or -all' }) })
  }

  // DKIM: the selectors are looked up side by side (one after the other, a slow resolver took 17 × 6 s); the first
  // in order with a key wins.
  const selectors = o.selector ? [o.selector] : [...new Set([...p.selectors, ...COMMON_SELECTORS])]
  const answers = await Promise.all(selectors.map((sel) => txt(resolve, `${sel}._domainkey.${domain}`)))
  let found: { selector: string; record: string } | null = null
  for (const [i, r] of answers.entries()) {
    const rec = (r ?? []).find((x) => /(^|;)\s*(v=DKIM1|p=)/i.test(x))
    if (rec) { found = { selector: selectors[i], record: rec }; break }
  }
  const lookupFailed = answers.some((r) => r === null)
  if (!found && lookupFailed) {
    checks.push({ id: 'dkim', status: 'warn', ...(o.selector ? { selector: o.selector } : {}), summary: 'The DNS lookup failed, so DKIM could not be checked.', records: [], hint: 'Try again in a moment' })
  } else if (found) {
    const revoked = /(^|;)\s*p=\s*(;|$)/i.test(found.record)
    checks.push({ id: 'dkim', status: revoked ? 'fail' : 'pass', selector: found.selector, summary: revoked ? `The DKIM key at ${found.selector}._domainkey is empty (revoked).` : `DKIM is set up (selector "${found.selector}").`, records: [found.record.length > 120 ? found.record.slice(0, 120) + '…' : found.record], ...(revoked ? { hint: 'Publish the current key from your provider' } : {}) })
  } else if (o.selector) {
    checks.push({ id: 'dkim', status: 'fail', selector: o.selector, summary: `No DKIM key at ${o.selector}._domainkey.${domain}.`, records: [], hint: 'Add the DKIM record (TXT or CNAME) your provider shows for this domain, then check again; DNS changes can take a while' })
  } else {
    checks.push({ id: 'dkim', status: 'warn', summary: 'No DKIM key was found under the usual selectors. Providers often use their own selector names.', records: [], hint: 'Set the selector your provider uses in Settings › Email › Delivery → Domain check (e.g. "resend" or "s1") and check again' })
  }

  // DMARC
  const d = await txt(resolve, `_dmarc.${domain}`)
  const dmarc = (d ?? []).filter((r) => /^v=DMARC1/i.test(r))
  if (d === null) checks.push({ id: 'dmarc', status: 'warn', summary: 'The DNS lookup failed, so DMARC could not be checked.', records: [] })
  else if (!dmarc.length) checks.push({ id: 'dmarc', status: 'warn', summary: `${domain} has no DMARC policy. Gmail and Yahoo require one from bulk senders, and it lets you see who sends mail as your domain.`, records: [], hint: `Add a TXT record on _dmarc.${domain}: "v=DMARC1; p=none; rua=mailto:dmarc@${domain}"` })
  else {
    const policy = /(^|;)\s*p=(\w+)/i.exec(dmarc[0])?.[2]?.toLowerCase()
    checks.push(policy === 'quarantine' || policy === 'reject'
      ? { id: 'dmarc', status: 'pass', summary: `DMARC is set up (policy "${policy}").`, records: dmarc }
      : { id: 'dmarc', status: 'warn', summary: 'DMARC is set up in monitoring mode (p=none): failing mail is still delivered.', records: dmarc, hint: 'Once reports show your mail passes, move to p=quarantine' })
  }
  const status: CheckStatus = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass'
  return { domain, status, checks, checkedAt: (o.now ?? new Date()).toISOString() }
}
