// WS-C (0.12): ready-to-paste embed code for a form type: plain HTML, browser fetch, a server-side call with a
// write-only token, and a Next.js server action. Pure, shared by the forms API, MCP and the Studio (Submissions summaries).
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { formFields } from '../content/visibility.ts'
import { formFieldTargets } from './references.ts' // TES-566

export interface FormSnippets {
  /** Plain HTML form (works without JavaScript; posts from the visitor's browser). */
  html: string
  /** Browser fetch with JSON. */
  fetch: string
  /** Any server (Node, Deno, Bun, edge) with a write-only token from an environment variable. */
  server: string
  /** Next.js server action with the separe SDK and a write-only token. */
  next: string
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const js = (s: string) => JSON.stringify(s).slice(1, -1).replace(/'/g, "\\'")
const required = (f: FieldDef) => !Array.isArray(f.validation) && !!(f.validation as { required?: boolean } | undefined)?.required
const isFile = (f: FieldDef) => f.type === 'file' || f.type === 'image'
const listOf = (f: FieldDef) => (Array.isArray(f.options?.list) ? f.options!.list as (string | { title?: string; value: string })[] : null)
/** TES-566: a reference field (one document) or a reference field with `multiple` (an array of references). */
const isRef = (f: FieldDef) => f.type === 'reference' || (f.type === 'array' && !listOf(f) && (f.of ?? []).length > 0 && (f.of ?? []).every((m) => m.type === 'reference'))
/** A placeholder for the id the page fills in: "listing" → LISTING_ID, "blogPost" → BLOG_POST_ID. */
const idPlaceholder = (f: FieldDef, i = 0) => {
  const types = formFieldTargets(f)
  const t = types[i % Math.max(types.length, 1)] ?? 'document'
  return `${t.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()}_ID`
}

function input(f: FieldDef): string {
  const label = esc(f.title ?? f.name)
  // TES-566: the page fills in the id of the document it shows (a listing, an event); never a picker of documents.
  if (isRef(f)) {
    const what = formFieldTargets(f).join(' or ') || 'document'
    if (f.type === 'reference') return `  <!-- ${esc(f.name)}: the id of the ${esc(what)} this page shows (your site fills it in) -->\n  <input type="hidden" name="${f.name}" value="${idPlaceholder(f)}">`
    return `  <!-- ${esc(f.name)}: one input per ${esc(what)} id (your site fills them in) -->\n  <input type="hidden" name="${f.name}" value="${idPlaceholder(f, 0)}">\n  <input type="hidden" name="${f.name}" value="${idPlaceholder(f, 1)}">`
  }
  const req = required(f) ? ' required' : ''
  if (f.type === 'boolean') {
    const text = esc(String(f.options?.consentText ?? f.title ?? f.name))
    return `  <label><input type="checkbox" name="${f.name}"${f.options?.consent ? ' required' : ''}> ${text}</label>`
  }
  if (f.type === 'text') return `  <label>${label}<textarea name="${f.name}"${req}></textarea></label>`
  if (isFile(f)) return `  <label>${label}<input type="file" name="${f.name}"${req}></label>`
  const list = listOf(f)
  if (list) {
    const opts = list.map((o) => typeof o === 'string' ? { title: o, value: o } : { title: o.title ?? o.value, value: o.value })
    return `  <label>${label}<select name="${f.name}"${req}>\n    <option value="">Choose…</option>\n${opts.map((o) => `    <option value="${esc(o.value)}">${esc(o.title)}</option>`).join('\n')}\n  </select></label>`
  }
  const type = f.type === 'email' ? 'email' : f.type === 'number' ? 'number' : f.type === 'url' ? 'url' : f.type === 'date' ? 'date' : f.name === 'phone' ? 'tel' : 'text'
  const extra = f.type === 'number' && f.initialValue !== undefined ? ` value="${esc(String(f.initialValue))}"` : ''
  return `  <label>${label}<input name="${f.name}" type="${type}"${req}${extra}></label>`
}

function sample(f: FieldDef): string {
  if (isRef(f)) return f.type === 'reference' ? `'${idPlaceholder(f)}'` : `['${idPlaceholder(f, 0)}', '${idPlaceholder(f, 1)}']`
  if (f.type === 'boolean') return 'true'
  if (f.type === 'number') return String(typeof f.initialValue === 'number' ? f.initialValue : 1)
  if (f.type === 'email') return "'ada@example.com'"
  if (f.type === 'url') return "'https://example.com'"
  if (f.type === 'date') return "'2026-12-31'"
  const list = listOf(f)
  if (list?.length) return `'${js(typeof list[0] === 'string' ? list[0] : list[0].value)}'`
  return f.name === 'name' ? "'Ada Lovelace'" : f.name === 'phone' ? "'+1 555 0100'" : `'…'`
}

/** Embed snippets for a form type at `endpoint` (`…/p/<project>/v1/forms/<dataset>/<type>`). */
export function formSnippets(o: { endpoint: string; type: TypeDef; page?: string }): FormSnippets {
  const t = o.type
  const page = o.page ?? '/contact'
  const fields = formFields(t).filter((f) => isRef(f) || (f.type !== 'array' && f.type !== 'reference' && f.type !== 'object'))
  const hasFile = fields.some(isFile)
  const honeypot = t.form?.honeypot
  const captcha = t.form?.captcha?.provider
  const widget = captcha === 'turnstile' ? '  <div class="cf-turnstile" data-sitekey="YOUR_SITE_KEY"></div>\n'
    : captcha === 'hcaptcha' ? '  <div class="h-captcha" data-sitekey="YOUR_SITE_KEY"></div>\n'
    : captcha === 'recaptcha' ? '  <div class="g-recaptcha" data-sitekey="YOUR_SITE_KEY"></div>\n' : ''
  const html = `<form action="${esc(o.endpoint)}" method="post"${hasFile ? ' enctype="multipart/form-data"' : ''}>
  <input type="hidden" name="_page" value="${esc(page)}">
${fields.map(input).join('\n')}
${honeypot ? `  <!-- spam trap: hidden from people, filled in by bots; leave it empty -->\n  <input name="${honeypot}" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-10000px">\n` : ''}${widget}  <button>Send</button>
</form>`

  const jsonFields = fields.filter((f) => !isFile(f) && (required(f) || isRef(f) || f.options?.consent || ['name', 'email', 'message'].includes(f.name)))
  const body = ['_page: location.pathname', ...jsonFields.map((f) => `${f.name}: ${sample(f)}`)].join(', ')
  const fetchJs = `const res = await fetch('${js(o.endpoint)}', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
  body: JSON.stringify({ ${body} }),
})
// 201 { ok: true, id } · 422 { error: { code: 'validation_failed', details: [{ path, message }] } }${hasFile ? '\n// Files: send a FormData body (multipart) instead of JSON.' : ''}`

  const serverBody = [`_page: '${js(page)}'`, ...jsonFields.map((f) => `${f.name}: ${sample(f)}`)].join(', ')
  const server = `// Server only. SEPARE_FORMS_TOKEN: a write-only token (Settings › API › Tokens → "Form submission (write-only)").
// It can create ${t.name} submissions and nothing else: it cannot read them back.
const res = await fetch('${js(o.endpoint)}', {
  method: 'POST',
  headers: {
    authorization: \`Bearer \${process.env.SEPARE_FORMS_TOKEN}\`,
    'content-type': 'application/json',
    // 'x-separe-client-ip': visitorIp, // forward the visitor's IP so rate limits apply per visitor
  },
  body: JSON.stringify({ ${serverBody} }),
})
if (!res.ok) throw new Error((await res.json()).error?.message)`

  const next = `// app/contact/actions.ts
'use server'
import { headers } from 'next/headers'
import { client } from '@/lib/separe'

// Write-only token, server only: it can create submissions and never read them.
const writer = client.withConfig({ token: process.env.SEPARE_FORMS_TOKEN })

export async function submit(_prev: unknown, data: FormData) {
  const ip = (await headers()).get('x-forwarded-for')?.split(',')[0]?.trim()
  try {
    // Typed per form with \`separe typegen\` output; a 422 carries field errors like validateForm() in the browser.
    await writer.forms.submit('${js(t.name)}', data, { page: '${js(page)}', clientIp: ip })
    return { status: 'sent' }
  } catch (e) {
    return { status: 'error', message: (e as Error).message }
  }
}`
  return { html, fetch: fetchJs, server, next }
}
