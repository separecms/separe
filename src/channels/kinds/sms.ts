// Text messages through Twilio, Vonage or an HTTP gateway: plain HTTP APIs, no SDK. A daily cap (UTC) limits the cost.
import { clip } from '../../activity/actions.ts'
import { channelPost, invalidChannel, safeOpen, unreadable, type ChannelKindDefinition, type SendContext } from '../kind.ts'
import { SMS_PROVIDERS, type Attempt, type Channel, type ChannelConfig, type Message, type Outgoing, type SmsProvider } from '../types.ts'

export const SMS_TITLES: Record<SmsProvider, string> = { twilio: 'Twilio', vonage: 'Vonage', http: 'HTTP gateway' }
export const MAX_NUMBERS = 10
export const DEFAULT_DAILY_CAP = 50
export const MAX_DAILY_CAP = 1000
/** E.164: a plus, a country code and up to 15 digits. */
const E164 = /^\+[1-9]\d{6,14}$/
/** An SMS sender: an E.164 number, an alphanumeric sender id (up to 11 characters), or a Twilio Messaging Service SID. */
const SENDER = /^(\+[1-9]\d{6,14}|[A-Za-z0-9][A-Za-z0-9 ]{0,10}|MG[0-9a-fA-F]{32})$/

/** Where Twilio and Vonage are reached (tests point both at a local receiver). */
const API = { twilio: 'https://api.twilio.com', vonage: 'https://rest.nexmo.com' }
/** Tests: send the SMS providers' calls to a local receiver. */
export function setSmsApiBase(base: { twilio?: string; vonage?: string } | null) {
  API.twilio = base?.twilio ?? 'https://api.twilio.com'
  API.vonage = base?.vonage ?? 'https://rest.nexmo.com'
}

/**
 * SMS short links. A delivery's link becomes `<public URL>/n/<code>`, the code being the delivery id without its `ndl_`
 * prefix (20 random characters, about 100 bits): GET /n/:code (src/server/routes/notification-channels.ts) redirects to
 * the delivery's Studio link while the delivery is kept (30 days), and answers 404 after that.
 */
export const shortLinkOf = (publicUrl: string, deliveryId: string) => `${publicUrl.replace(/\/$/, '')}/n/${deliveryId.replace(/^ndl_/, '')}`
/** The title and the link, within two segments. */
export function smsText(m: Message, shortUrl?: string | null): string {
  const link = m.url ? ` ${shortUrl ?? m.url}` : ''
  return `${clip(m.title, Math.max(40, 300 - link.length))}${link}`
}

export const sms: ChannelKindDefinition = {
  kind: 'sms', title: 'SMS', settings: ['provider', 'numbers', 'sender', 'dailyCap', 'accountSid', 'shortLinks'],
  needs: 'provider (twilio, vonage or http), numbers in E.164, sender, dailyCap and the provider\'s credentials: accountSid and authToken (twilio), apiKey and apiSecret (vonage), url and an optional token (http)',
  secrets: (c) => (c.provider === 'twilio' ? { required: ['authToken'] } : c.provider === 'vonage' ? { required: ['apiSecret'] } : { required: ['url', 'signingSecret'], optional: ['token'] }),
  check: (d) => {
    const provider = d.keep('provider') as SmsProvider
    if (!(SMS_PROVIDERS as readonly string[]).includes(provider)) throw invalidChannel(`provider must be one of ${SMS_PROVIDERS.join(', ')}`, Object.entries(SMS_TITLES).map(([k, t]) => `${k}: ${t}`).join(', '), { providers: SMS_PROVIDERS })
    if (d.prev && d.prev.config.provider !== provider && !d.has('authToken') && !d.has('apiSecret') && !d.has('url')) throw invalidChannel('Changing the SMS connector needs its credentials', `Send the ${provider} credentials with the change`)
    const v = d.keep('numbers')
    const numbers = Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? '').replace(/[\s()-]/g, '')).filter(Boolean))] : []
    if (!numbers.length || numbers.length > MAX_NUMBERS) throw invalidChannel(`numbers is a list of 1 to ${MAX_NUMBERS} phone numbers in E.164`, 'A plus, the country code and the number, without spaces: +421900123456')
    const wrong = numbers.find((x) => !E164.test(x))
    if (wrong) throw invalidChannel(`Not a phone number in E.164: ${wrong}`, 'A plus, the country code and the number: +421900123456')
    const c: ChannelConfig = { provider, numbers }
    const sender = String(d.keep('sender') ?? '').trim()
    if (provider !== 'http' || sender) {
      if (!SENDER.test(sender)) throw invalidChannel('sender is: a number in E.164, an alphanumeric sender id of up to 11 characters, or (Twilio) a Messaging Service SID', 'e.g. "+15005550006" or "Separe"')
      c.sender = sender
    }
    const cap = d.keep('dailyCap')
    c.dailyCap = cap === undefined || cap === null ? DEFAULT_DAILY_CAP : Number(cap)
    if (!Number.isInteger(c.dailyCap) || c.dailyCap < 1 || c.dailyCap > MAX_DAILY_CAP) throw invalidChannel(`dailyCap is a whole number from 1 to ${MAX_DAILY_CAP}`, 'The most text messages a day (UTC); SMS costs money, so keep it low')
    if (d.keep('shortLinks') === true) c.shortLinks = true
    if (provider === 'twilio') {
      c.accountSid = String(d.keep('accountSid') ?? '')
      if (!/^AC[0-9a-fA-F]{32}$/.test(c.accountSid)) throw invalidChannel('accountSid is the Twilio Account SID (AC followed by 32 characters)', 'Copy it from the Twilio Console › Account info')
      d.secret('authToken')
    } else if (provider === 'vonage') {
      c.apiKey = String(d.keep('apiKey') ?? '')
      if (!/^[A-Za-z0-9]{6,32}$/.test(c.apiKey)) throw invalidChannel('apiKey is the Vonage API key', 'Copy it from the Vonage API Dashboard')
      d.secret('apiSecret')
    } else { d.url(); d.secret('token', true); d.signing() }
    return c
  },
  target: (c) => (c.provider ? `${SMS_TITLES[c.provider]}: ${(c.numbers ?? []).length} number${(c.numbers ?? []).length === 1 ? '' : 's'}` : null),
  render: (m, meta) => ({ text: smsText(m, meta.channel.config.shortLinks ? shortLinkOf(meta.publicUrl, meta.id) : null) }),
  send: async (ctx, c, o, r) => {
    const done = new Set(o.progress?.sent ?? [])
    const cap = c.config.dailyCap ?? DEFAULT_DAILY_CAP
    let today = ctx.smsToday(c.id)
    let units = o.units
    let last: Attempt = { ok: true }
    for (const to of c.config.numbers ?? []) {
      if (done.has(to)) continue
      if (today >= cap) return { ok: false, skipped: true, permanent: true, error: `sms_daily_cap: the channel sent its ${cap} text messages for today (UTC); the rest are not sent`, units, progress: { sent: [...done] } }
      last = await textOne(ctx, c, to, r.text ?? '', o)
      if (!last.ok) return { ...last, units, progress: { sent: [...done] } }
      done.add(to); units++; today++
    }
    return { ...last, ok: true, units, progress: { sent: [...done] }, response: `${done.size} text message${done.size === 1 ? '' : 's'} sent` }
  },
}

const FORM = { 'content-type': 'application/x-www-form-urlencoded' }
async function textOne(ctx: SendContext, c: Channel, to: string, text: string, o: Outgoing): Promise<Attempt> {
  const { provider, accountSid, apiKey, sender } = c.config
  if (provider === 'twilio') {
    const token = safeOpen(c.secrets, 'authToken')
    if (!token) return unreadable('The Twilio auth token')
    const form = new URLSearchParams({ To: to, Body: text, ...(sender!.startsWith('MG') ? { MessagingServiceSid: sender! } : { From: sender! }) })
    return channelPost(ctx, `${API.twilio}/2010-04-01/Accounts/${accountSid}/Messages.json`, form.toString(), { ...FORM, authorization: `Basic ${Buffer.from(`${accountSid}:${token}`).toString('base64')}` })
  }
  if (provider === 'vonage') {
    const secret = safeOpen(c.secrets, 'apiSecret')
    if (!secret) return unreadable('The Vonage API secret')
    const r = await channelPost(ctx, `${API.vonage}/sms/json`, new URLSearchParams({ api_key: apiKey!, api_secret: secret, from: sender!, to: to.slice(1), text }).toString(), FORM)
    if (!r.ok) return r
    // Vonage answers 200 with a status per message part: "0" is accepted.
    try {
      const parts = (JSON.parse(r.response ?? '{}') as { messages?: { status?: string; 'error-text'?: string }[] }).messages ?? []
      const wrong = parts.find((m) => m.status !== '0')
      if (wrong) return { ok: false, status: r.status, response: r.response, error: `Vonage refused the message: ${wrong['error-text'] ?? `status ${wrong.status}`}`, permanent: wrong.status !== '1' }
    } catch { /* an answer without parts: accepted */ }
    return r
  }
  const url = safeOpen(c.secrets, 'url')
  if (!url) return unreadable('The gateway URL')
  const token = safeOpen(c.secrets, 'token')
  return channelPost(ctx, url, JSON.stringify({ to, from: sender ?? null, text, id: o.id, test: o.test }), { ...(token ? { authorization: `Bearer ${token}` } : {}), 'separe-delivery-id': o.id }, safeOpen(c.secrets, 'signingSecret'))
}
