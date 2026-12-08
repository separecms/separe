// TES-684: the demo's locked document type. Policies (privacy policy, terms of use, cookie policy) are published legal
// texts: once a version is out, nobody edits it, so the type is locked in the schema (options.locked: true, the
// type_locks module). The Studio shows the padlock and the read-only notice, and an admin can unlock it for a while to
// publish a new version. Mirrored by examples/next-site/separe.schema.ts (type `policy`) and shown on the website
// under /legal/<slug>.
//
// The seed writes the documents first and locks the type after: it deploys the schema without the lock, writes and
// publishes the policies as any editor would, then deploys the schema as it is in code (with options.locked). No write
// bypasses the lock.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { SchemaDefinition, TypeDef } from '../../schema/types.ts'

export const POLICY_TYPE: TypeDef = {
  name: 'policy', type: 'document', title: 'Policy', icon: 'scale',
  description: 'Published legal texts of the website: privacy policy, terms of use, cookie policy. The type is locked: a published version is final; an admin unlocks it for a while to publish a new version.',
  options: { locked: true },
  fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
    { name: 'version', type: 'string', description: 'The version readers see, e.g. "2.1"' },
    { name: 'effectiveFrom', type: 'date', title: 'In effect from' },
    { name: 'summary', type: 'text', options: { rows: 3 } },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
  ],
} as TypeDef

const block = (key: string, text: string, style = 'normal') => ({ _type: 'block', _key: key, style, markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })

/** The three policies: id = slug. */
export const DEMO_POLICIES = [
  { id: 'privacy-policy', title: 'Privacy policy', version: '2.1', effectiveFrom: '2026-03-01',
    summary: 'What personal data the Separe Demo collects through its forms, why, how long it is kept and how to ask for it to be deleted.',
    body: [
      block('p1', 'What we collect', 'h2'),
      block('p2', 'When you send a form (contact, newsletter, event registration), we store what you typed in it and the time you sent it. We do not track you across other websites.'),
      block('p3', 'How long we keep it', 'h2'),
      block('p4', 'Form submissions are deleted automatically after their retention period, at most twelve months. Ask us at hello@example.com to delete yours sooner.'),
    ] },
  { id: 'terms-of-use', title: 'Terms of use', version: '1.4', effectiveFrom: '2026-01-15',
    summary: 'The rules for using the Separe Demo websites and their content.',
    body: [
      block('t1', 'Using this website', 'h2'),
      block('t2', 'The content of this demo is sample content. You may read, share and link to it; you may not present it as your own.'),
      block('t3', 'Changes to these terms', 'h2'),
      block('t4', 'A new version of these terms is published here with its date. The version in effect is the one shown on this page.'),
    ] },
  { id: 'cookie-policy', title: 'Cookie policy', version: '1.0', effectiveFrom: '2025-11-01',
    summary: 'The demo websites set no tracking cookies; this page lists the one cookie draft mode uses.',
    body: [
      block('c1', 'Cookies we set', 'h2'),
      block('c2', 'None for visitors. Editors who preview drafts get one session cookie for draft mode, removed when they leave preview.'),
    ] },
] as const

/** The schema as the seed deploys it before the policies exist: the same, without the lock. */
export function withoutTypeLocks(schema: SchemaDefinition): SchemaDefinition {
  return { ...schema, types: schema.types.map((t) => {
    const o = t.options as { locked?: unknown } | undefined
    if (o?.locked === undefined) return t
    const { locked: _locked, ...rest } = o as Record<string, unknown>
    return { ...t, options: rest }
  }) }
}

/** Write and publish the policies (the type is not locked yet; see the top of this file). */
export function seedPolicies(app: App, ctx: Ctx) {
  app.content.actions(ctx, DEMO_POLICIES.map((p) => ({ actionType: 'create' as const, type: 'policy', id: p.id, attributes: {
    title: p.title, slug: { _type: 'slug', current: p.id }, version: p.version, effectiveFrom: p.effectiveFrom, summary: p.summary, body: p.body.map((b) => ({ ...b })),
  } })))
  app.content.actions(ctx, DEMO_POLICIES.map((p) => ({ actionType: 'publish' as const, id: p.id })))
}
