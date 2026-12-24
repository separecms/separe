// TES-582: the email domains of an organization. A sign-in counts only for an address at exactly a domain the
// organization proved to own: with a TXT record in its DNS, or because an instance admin confirmed it.
import { Resolver } from 'node:dns/promises'
import { domainToASCII } from 'node:url'
import type { SsoDomain } from './store.ts'
import { SepareError } from '../../lib/errors.ts'

/** Mail services where anybody gets an address: a proof of the domain is never a proof of the organization. */
const PUBLIC_MAIL = new Set(`gmail.com googlemail.com outlook.com hotmail.com live.com msn.com yahoo.com ymail.com rocketmail.com icloud.com me.com mac.com aol.com gmx.com gmx.de gmx.net gmx.at gmx.ch web.de
  t-online.de freenet.de mail.com proton.me protonmail.com pm.me tutanota.com tuta.io tuta.com zoho.com zohomail.com yandex.com yandex.ru mail.ru inbox.ru bk.ru list.ru qq.com 163.com 126.com sina.com naver.com
  daum.net hanmail.net orange.fr free.fr laposte.net wanadoo.fr sfr.fr libero.it virgilio.it tiscali.it alice.it seznam.cz email.cz centrum.cz post.cz azet.sk centrum.sk zoznam.sk post.sk pobox.sk wp.pl o2.pl
  onet.pl interia.pl op.pl fastmail.com hey.com duck.com rediffmail.com uol.com.br bol.com.br terra.com.br comcast.net verizon.net att.net sbcglobal.net cox.net btinternet.com ntlworld.com virginmedia.com sky.com
  bigpond.com optusnet.com.au hotmail.co.uk hotmail.fr hotmail.de hotmail.it outlook.fr outlook.de yahoo.co.uk yahoo.fr yahoo.de yahoo.co.jp live.co.uk ziggo.nl kpnmail.nl telenet.be mailinator.com yopmail.com`.split(/\s+/))

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/
/** "Example.COM", "@example.com" and "bücher.example" as they are compared, or null when it is no domain name. */
export function normalizeDomain(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 300) return null
  const d = domainToASCII(v.trim().replace(/^@/, '').replace(/\.$/, '')).toLowerCase()
  const labels = d.split('.')
  return d.length <= 253 && labels.length >= 2 && labels.every((l) => LABEL.test(l)) && !/^\d+$/.test(labels.at(-1)!) ? d : null
}
/** The domain of an address, as normalizeDomain gives it, or null for anything that is not one address. */
export function domainOf(email: string): string | null {
  const m = /^[^\s@"<>(),;:\\[\]]+@([^\s@]+)$/.exec(email)
  return m ? normalizeDomain(m[1]) : null
}
export function domainFrom(v: unknown): string {
  const d = normalizeDomain(v)
  if (!d) throw new SepareError(422, 'invalid_sso_settings', 'This is not a domain name', { details: { field: 'domain' }, hint: 'Enter the part after the @ of your email addresses, such as example.com' })
  if (PUBLIC_MAIL.has(d)) throw new SepareError(422, 'invalid_sso_settings', `Anybody can have an address at ${d}`, { details: { field: 'domain' }, hint: 'Single sign-on works with a domain that belongs to your organization' })
  return d
}

/** The record that proves the domain: under a name of its own, so it never touches the records of the website or of email. */
export const recordOf = (d: Pick<SsoDomain, 'domain' | 'token'>) => ({ type: 'TXT' as const, name: `_separe-sso.${d.domain}`, value: `separe-sso=${d.token}` })

export type TxtLookup = (name: string) => Promise<string[][]>
let lookup: TxtLookup | null = null
/** Tests answer DNS questions themselves. */
export function setTxtLookup(fn: TxtLookup | null): void { lookup = fn }
const ask: TxtLookup = (name) => (lookup ?? ((n) => new Resolver({ timeout: 4000, tries: 2 }).resolveTxt(n)))(name)

/** Is the record there? `found`: how many TXT records the name has (another value: a typing mistake). */
export async function checkRecord(d: Pick<SsoDomain, 'domain' | 'token'>): Promise<{ ok: boolean; found: number; error: string | null }> {
  const r = recordOf(d)
  try {
    const rows = (await ask(r.name)).map((parts) => parts.join('').trim())
    return { ok: rows.includes(r.value), found: rows.length, error: null }
  } catch (e) {
    const code = String((e as { code?: unknown }).code ?? 'EUNKNOWN')
    return { ok: false, found: 0, error: ['ENOTFOUND', 'ENODATA'].includes(code) ? null : code }
  }
}
