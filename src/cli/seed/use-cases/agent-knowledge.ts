// The use case "Content operations with AI agents" (separe.dev/use-cases/ai-agents), as a private knowledge base: the
// support team of Tillbook, an invented invoicing app, keeps its help articles, internal policies (refunds, escalation,
// data protection, account access), FAQ entries, troubleshooting procedures and release notes in Separe, and its AI
// support agent reads them over MCP. Nothing is public: the dataset is private, and the agent reads with a read-only
// token. The server cuts every document (and the attached PDF) into keyed passages, so the agent searches with
// `search_documents { passages: true }`, reads with `get_passages` and cites `{ document, revision, passage }`. Project
// instructions tell every AI how to answer from it. The type and field names (category, article, releaseNote) follow
// the use-case page (separe-web, cases/ai-agents.ts); policy, faq and procedure are this project's own.
import type { FieldDef, SchemaDefinition, TypeDef } from '../../../schema/types.ts'
import { markdownToBlocks } from '../../../content/markdown.ts'
import { defaultAiSettings } from '../../../ai/settings.ts'
import { setBuiltin } from '../../../ai/agents.ts'
import { createAgent } from '../../../ai/custom-agents.ts'
import { seedMcpServer, type DemoMcpServer } from '../mcp-servers.ts' // TES-1012
import type { Doc, ImageValue, PersonKey, UseCase, UseCaseKit } from './kit.ts'

const COMPANY = 'Tillbook'
/** The types the support agent reads (its token's read scope). */
const KNOWLEDGE_TYPES = ['article', 'policy', 'faq', 'procedure', 'category', 'releaseNote']

/**
 * TES-1012: what the chat in the Tillbook app may read: published help articles and FAQ entries for customers. Policies,
 * procedures and everything marked "Support team only" do not exist there, whatever the chat is asked.
 */
export const CUSTOMER_ANSWERS: DemoMcpServer = {
  title: 'Customer answers',
  description: 'Help articles and FAQ entries that may be quoted to customers of Tillbook, for the chat in the app.',
  instructions: 'Answer in the customer\'s language, in short sentences, from these articles only. Name buttons and menus as the article shows them. Never promise a refund, a credit or a date. When nothing here answers the question, offer to pass it to a person.',
  definition: { access: 'read', types: { article: { filter: 'audience == "customers"', private: true }, faq: { filter: 'audience == "customers"', private: true } }, media: 'none', people: [] },
}

// ------------------------------------------------------------------ rich text with stable keys
type Part = string | Record<string, unknown>
const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)

/**
 * Markdown (and ready-made members such as an image) as Portable Text whose keys read well in a citation: a heading's
 * key is its text (`annual-plans`), the blocks under it count on (`annual-plans-1`). Passages take the key of their
 * first block, so the agent cites `body#annual-plans` and the key stays the same on every seed.
 */
function rich(...parts: Part[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const used = new Set<string>()
  const unique = (k: string) => { let key = k, i = 2; while (used.has(key)) key = `${k}-${i++}`; used.add(key); return key }
  let section = 'intro', n = 0
  for (const part of parts) {
    if (typeof part !== 'string') { out.push({ ...part, _key: unique(String(part._key ?? `${section}-${++n}`)) }); continue }
    for (const b of markdownToBlocks(part.trim(), { callout: true }) as Record<string, unknown>[]) {
      const children = Array.isArray(b.children) ? (b.children as Record<string, unknown>[]) : null
      const heading = b._type === 'block' && /^h[1-6]$/.test(String(b.style))
      if (heading) { section = slugOf(children!.map((c) => c.text ?? '').join('')); n = 0 }
      const key = unique(heading ? section : `${section}-${++n}`)
      out.push({ ...b, _key: key, ...(children ? { children: children.map((c, j) => ({ ...c, _key: `${key}-s${j}` })) } : {}) })
    }
  }
  return out
}

// ------------------------------------------------------------------ the schema
const PLANS = ['Starter', 'Team', 'Business']
const TEAMS = ['Support', 'Billing', 'Banking', 'Privacy', 'Security']
const AUDIENCE: FieldDef = { name: 'audience', type: 'string', title: 'Audience', initialValue: 'customers', validation: { required: true },
  description: 'Customers: an agent may quote it in an answer. Support team only: an agent uses it to decide, and never quotes it to a customer.',
  options: { layout: 'radio', list: [{ value: 'customers', title: 'Customers' }, { value: 'internal', title: 'Support team only' }] } } as FieldDef
const OWNER: FieldDef = { name: 'owner', type: 'user', title: 'Owner', description: 'The person who keeps it correct. Agents hand questions about it to this person.' } as FieldDef
const TEAM: FieldDef = { name: 'team', type: 'string', options: { list: TEAMS } } as FieldDef
const RELATED: FieldDef = { name: 'related', type: 'array', title: 'Related', description: 'What an agent should read next.',
  of: [{ type: 'reference', to: [{ type: 'article' }, { type: 'policy' }, { type: 'faq' }, { type: 'procedure' }] }] } as FieldDef
/** Rich text: headings cut it into passages an agent can cite. */
const BODY = (title?: string): FieldDef => ({ name: 'body', type: 'array', ...(title ? { title } : {}),
  description: 'One topic per heading: each heading starts a passage that agents cite.',
  of: [{ type: 'block' }, { type: 'callout' }, { type: 'image', fields: [{ name: 'alt', type: 'string', validation: { required: true } }, { name: 'caption', type: 'string' }] }] }) as FieldDef
const REVIEW_GROUPS = [{ name: 'content', title: 'Content', default: true }, { name: 'review', title: 'Ownership and review' }]

export const KNOWLEDGE_SCHEMA: SchemaDefinition = { types: [
  { name: 'category', type: 'document', visibility: 'private', title: 'Category', icon: 'folder',
    description: 'A product area of Tillbook. Help articles, FAQ entries and procedures belong to one.',
    preview: { select: { title: 'title', subtitle: 'description' } },
    fields: [
      { name: 'title', type: 'string', validation: { required: true, max: 60 } },
      { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
      { name: 'description', type: 'text', options: { rows: 2 } },
    ] },
  { name: 'article', type: 'document', visibility: 'private', title: 'Help article', icon: 'book-open', ai: { requireHumanReview: true },
    description: 'How to do one task in Tillbook, step by step. Customer articles may be quoted to customers; internal ones are for the support team.',
    groups: REVIEW_GROUPS,
    preview: { select: { title: 'title', subtitle: 'summary' } },
    // The article layout: the summary under the title, the steps on the writing canvas, the facts in the sidebar.
    editor: {
      mode: 'article', title: 'title', lead: 'summary', body: 'body',
      panels: [
        { name: 'article', title: 'Article', fields: ['category', 'audience', 'plans', 'slug'] },
        { name: 'review', title: 'Ownership and review', group: 'content', fields: ['owner', 'team', 'lastVerified'] },
        { name: 'related', title: 'Related', position: 'below', fields: ['related'] },
      ],
    },
    orderings: [{ name: 'verified', title: 'Oldest check first', by: [{ field: 'lastVerified', direction: 'asc' }] }],
    fields: [
      { name: 'title', type: 'string', group: 'content', validation: { required: true, max: 80 } },
      { name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } },
      { name: 'category', type: 'reference', group: 'content', to: [{ type: 'category' }], validation: { required: true } },
      { ...AUDIENCE, group: 'content' },
      { name: 'summary', type: 'text', group: 'content', options: { rows: 3 }, description: 'One or two sentences. Search results show it.', validation: { max: 240 } },
      { ...BODY(), group: 'content' },
      { name: 'plans', type: 'array', group: 'content', of: [{ type: 'string' }], options: { list: PLANS }, description: 'The plans that have the feature.' },
      { ...RELATED, group: 'content' },
      { ...OWNER, group: 'review' },
      { ...TEAM, group: 'review' },
      { name: 'lastVerified', type: 'date', group: 'review', description: 'The day someone checked the steps in the app.' },
    ] },
  { name: 'policy', type: 'document', visibility: 'private', title: 'Policy', icon: 'shield-check', ai: { requireHumanReview: true },
    description: 'A rule the support team and its agents follow: refunds, escalation, data protection, account access. Each has a version, the date it applies from and the person who approved it. Agents cite the published version only.',
    groups: REVIEW_GROUPS,
    fieldsets: [{ name: 'governance', title: 'Version and approval', columns: 3 }],
    preview: { select: { title: 'title', subtitle: 'code' } },
    // The article layout: what agents may tell customers under the title, the policy on the writing canvas, the version
    // and its approval in the sidebar.
    editor: {
      mode: 'article', title: 'title', lead: 'customerSummary', body: 'body',
      panels: [
        { name: 'policy', title: 'Policy', fields: ['code', 'slug', 'attachment'] },
        { name: 'governance', title: 'Version and approval', group: 'content', fields: ['version', 'effectiveFrom', 'nextReview', 'approver', 'owner', 'team'] },
        { name: 'related', title: 'Related', position: 'below', fields: ['related'] },
      ],
    },
    orderings: [{ name: 'code', title: 'Code', by: [{ field: 'code', direction: 'asc' }] }],
    fields: [
      { name: 'title', type: 'string', group: 'content', validation: { required: true, max: 80 } },
      { name: 'code', type: 'string', group: 'content', description: 'POL- and two digits. Agents name it when they cite the policy.',
        validation: { required: true, unique: true, regex: '^POL-\\d{2}$', regexName: 'POL-01' } },
      { name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } },
      { name: 'customerSummary', type: 'text', title: 'What agents may tell customers', group: 'content', options: { rows: 3 },
        description: 'The part of the policy an agent may say to a customer, in plain words. The rest is for the team.', validation: { max: 400 } },
      { ...BODY('Policy'), group: 'content' },
      { name: 'attachment', type: 'file', group: 'content', options: { accept: 'application/pdf' }, description: 'A signed or legal version. Its text is searchable too.' },
      { ...RELATED, group: 'content' },
      { name: 'version', type: 'string', group: 'review', fieldset: 'governance', validation: { required: true, regex: '^\\d+\\.\\d+$', regexName: '3.2' } },
      { name: 'effectiveFrom', type: 'date', title: 'Applies from', group: 'review', fieldset: 'governance', validation: { required: true } },
      { name: 'nextReview', type: 'date', title: 'Next review', group: 'review', fieldset: 'governance' },
      { name: 'approver', type: 'user', group: 'review', description: 'Who approved this version.', validation: { required: true } },
      { ...OWNER, group: 'review' },
      { ...TEAM, group: 'review' },
    ] },
  { name: 'faq', type: 'document', visibility: 'private', title: 'FAQ entry', icon: 'message-circle-question', ai: { requireHumanReview: true },
    description: 'A question customers or the team ask often, with a short answer an agent can give as it is.',
    preview: { select: { title: 'question', subtitle: 'audience' } },
    fields: [
      { name: 'question', type: 'string', validation: { required: true, max: 140 } },
      { name: 'answer', type: 'text', options: { rows: 4 }, validation: { required: true, max: 800 } },
      { name: 'category', type: 'reference', to: [{ type: 'category' }] },
      AUDIENCE,
      RELATED,
    ] },
  { name: 'procedure', type: 'document', visibility: 'private', title: 'Procedure', icon: 'list-checks', ai: { requireHumanReview: true },
    description: 'What to check and do when something goes wrong for a customer, and when to escalate. For the support team only.',
    groups: REVIEW_GROUPS,
    fieldsets: [{ name: 'triage', title: 'Triage', columns: 2 }],
    preview: { select: { title: 'title', subtitle: 'priority' } },
    orderings: [{ name: 'priority', title: 'Priority', by: [{ field: 'priority', direction: 'asc' }] }],
    fields: [
      { name: 'title', type: 'string', group: 'content', validation: { required: true, max: 80 } },
      { name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } },
      { name: 'category', type: 'reference', group: 'content', to: [{ type: 'category' }] },
      { name: 'symptom', type: 'text', group: 'content', options: { rows: 2 }, description: 'What the customer reports or what the team sees.', validation: { required: true } },
      { name: 'priority', type: 'string', group: 'content', fieldset: 'triage', validation: { required: true },
        description: 'As in the escalation policy (POL-02).', options: { list: [
          { value: 'P1', title: 'P1, outage' }, { value: 'P2', title: 'P2, broken for one account' }, { value: 'P3', title: 'P3, question' }, { value: 'P4', title: 'P4, request' }] } },
      { name: 'escalateTo', type: 'string', title: 'Escalate to', group: 'content', fieldset: 'triage',
        options: { list: ['Tier 2 billing', 'Tier 2 banking', 'Engineering on call', 'Privacy team', 'Head of Customer Operations'] } },
      { ...BODY('Steps'), group: 'content' },
      { ...RELATED, group: 'content' },
      { ...OWNER, group: 'review' },
      { ...TEAM, group: 'review' },
      { name: 'lastVerified', type: 'date', group: 'review', description: 'The day someone ran the steps.' },
    ] },
  { name: 'releaseNote', type: 'document', visibility: 'private', title: 'Release note', icon: 'rocket', ai: { requireHumanReview: true },
    description: 'What a Tillbook release changed, linked to the help articles it changed. Agents read it to answer "since when".',
    preview: { select: { title: 'title', subtitle: 'version' } },
    orderings: [{ name: 'released', title: 'Newest', by: [{ field: 'releasedAt', direction: 'desc' }] }],
    fields: [
      { name: 'version', type: 'string', validation: { required: true, unique: true, regex: '^\\d+\\.\\d+$', regexName: '4.2' } },
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'releasedAt', type: 'date', validation: { required: true } },
      { name: 'highlights', type: 'array', of: [{ type: 'block' }] },
      { name: 'articles', type: 'array', title: 'Updated help articles', of: [{ type: 'reference', to: [{ type: 'article' }] }] },
    ] },
] as TypeDef[] }

// ------------------------------------------------------------------ the escalation diagram (drawn, private)
const box = (x: number, label: string, sub: string, fill: string) => `<rect x="${x}" y="230" width="320" height="180" rx="18" fill="${fill}"/>` +
  `<text x="${x + 160}" y="310" font-family="Helvetica, Arial, sans-serif" font-size="30" font-weight="700" fill="#ffffff" text-anchor="middle">${label}</text>` +
  `<text x="${x + 160}" y="355" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#e8ecff" text-anchor="middle">${sub}</text>`
const arrow = (x: number) => `<line x1="${x}" y1="320" x2="${x + 50}" y2="320" stroke="#5b6170" stroke-width="6"/><polygon points="${x + 50},306 ${x + 70},320 ${x + 50},334" fill="#5b6170"/>`
const TIERS_SVG = `<rect width="1600" height="640" fill="#f6f7fb"/>` +
  `<text x="80" y="120" font-family="Helvetica, Arial, sans-serif" font-size="40" font-weight="700" fill="#1d2230">Who answers a ticket</text>` +
  `<text x="80" y="170" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#5b6170">A ticket moves right when the tier before it cannot solve it (POL-02).</text>` +
  box(80, 'Support agent', 'AI, answers from the KB', '#2b3fd8') + arrow(410) + box(490, 'Tier 1', 'Support team', '#3a4a6b') + arrow(820) +
  box(900, 'Tier 2', 'Billing, banking, tax', '#3a4a6b') + arrow(1230) + `<rect x="1300" y="230" width="240" height="180" rx="18" fill="#b8402e"/>` +
  `<text x="1420" y="310" font-family="Helvetica, Arial, sans-serif" font-size="30" font-weight="700" fill="#ffffff" text-anchor="middle">On call</text>` +
  `<text x="1420" y="355" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#ffe9e4" text-anchor="middle">P1 only</text>` +
  `<text x="80" y="520" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#5b6170">Account takeover, personal data, legal threats and the press skip the queue: see "Escalate at once".</text>`

// ------------------------------------------------------------------ the content (invented)
const slug = (current: string) => ({ _type: 'slug', current })
/** A single reference (no `_key`: it is not in an array). */
const refTo = (id: string) => ({ _type: 'reference', _ref: id })
const userRef = (k: UseCaseKit, p: PersonKey) => ({ _type: 'userRef', id: k.user(p).id })

/** [id, title, description] */
const CATEGORIES: [string, string, string][] = [
  ['cat-getting-started', 'Getting started', 'Set up your company, your logo and your first customer.'],
  ['cat-invoices', 'Invoices', 'Create, send and correct invoices and credit notes.'],
  ['cat-payments', 'Payments', 'Card payments, bank transfers and payment reminders.'],
  ['cat-bank-feeds', 'Bank feeds', 'Connect a bank account and match its transactions.'],
  ['cat-team', 'Team and permissions', 'Invite colleagues and your accountant.'],
  ['cat-tax', 'Tax', 'VAT rates, tax reports and reverse charge.'],
  ['cat-subscription', 'Your Tillbook plan', 'Plans, prices, upgrades, cancelling and refunds of Tillbook charges.'],
]

interface ArticleSpec { id: string; title: string; category: string; audience: 'customers' | 'internal'; summary: string; body: string; plans: string[]; owner: PersonKey; team: string; verified: number; related?: string[] }
const ARTICLES: ArticleSpec[] = [
  { id: 'art-first-invoice', title: 'Send your first invoice', category: 'cat-getting-started', audience: 'customers', owner: 'amara', team: 'Support', verified: -61, plans: PLANS,
    summary: 'Create a customer, add the lines and send the invoice by email from Tillbook.',
    body: `Open **Invoices** and choose **New invoice**.

## Pick the customer

Type the customer's name. A new name opens **New customer**: a name and an email address are enough to send.

## Add the lines

Pick a product or type a line. Tillbook adds the VAT rate of the product; a typed line takes the default rate from **Settings › Tax**.

## Send it

Choose **Send**. The customer gets an email with a link to the invoice and a PDF. The invoice number is set when you send, so a draft has no number yet.` },
  { id: 'art-recurring-invoices', title: 'Set up recurring invoices', category: 'cat-invoices', audience: 'customers', owner: 'amara', team: 'Support', verified: -95, plans: ['Team', 'Business'],
    summary: 'Send the same invoice every month, quarter or year, with the date and the period filled in.',
    body: `Open a sent invoice and choose **Repeat**.

## Pick the schedule

Monthly, quarterly or yearly. The first copy goes out on the start date at 07:00 in your company's time zone. Each copy gets the next invoice number and the period in its lines, for example "Support, March".

## Stop or change it

Open **Invoices › Recurring**. A change applies from the next copy; copies already sent stay as they are.

## On the Starter plan

Recurring invoices need the Team or Business plan. On Starter, the **Repeat** button shows the plans.` },
  { id: 'art-credit-notes', title: 'Credit notes and refunds', category: 'cat-invoices', audience: 'customers', owner: 'amara', team: 'Support', verified: -38, plans: PLANS, related: ['faq-client-refund'],
    summary: 'Correct a sent invoice with a credit note, and record the refund when you pay your customer back.',
    body: `A sent invoice cannot be edited, because its number and amounts are already with your customer. Correct it with a credit note.

## Create a credit note

Open the invoice and choose **Credit note**. Tillbook copies the lines with negative amounts. Remove the lines you do not credit, then choose **Send**.

## Record the refund

When you pay the money back to your customer, open the credit note and choose **Record refund**. Pick the date and the account it was paid from.

> [!NOTE]
> This article is about refunds you give your own customers. A refund of a Tillbook subscription charge follows the refund policy (POL-01) and goes to the billing team.` },
  { id: 'art-payment-reminders', title: 'Send payment reminders', category: 'cat-payments', audience: 'customers', owner: 'sofia', team: 'Support', verified: -66, plans: PLANS,
    summary: 'Remind customers about overdue invoices, by hand or on a schedule of 3, 10 and 30 days after the due date.',
    body: `Open an overdue invoice and choose **Send reminder**. The customer gets the invoice link again, with the amount due and the days overdue.

## Automatic reminders

Turn on **Settings › Payments › Reminders** to send them 3, 10 and 30 days after the due date. Each reminder goes once; a paid invoice gets none.

## Late fees

Tillbook does not add late fees on its own. Add a line to a new invoice if your terms allow one.` },
  { id: 'art-connect-bank', title: 'Connect a bank feed', category: 'cat-bank-feeds', audience: 'customers', owner: 'kenji', team: 'Banking', verified: -152, plans: ['Team', 'Business'], related: ['proc-bank-feed-stopped'],
    summary: 'Link a business account so its transactions appear in Tillbook every morning.',
    body: `Open **Banking** and choose **Connect account**. Pick your bank and sign in on your bank's page; Tillbook never sees your bank password.

## When transactions arrive

New transactions arrive every morning by 07:00. The first sync loads the last 90 days.

## Renew the consent

Banks ask you to confirm the connection every 90 days. Tillbook emails the owner 7 days before it runs out. Until you confirm, the feed stops.

## Which banks

The list shows the banks we support in your country. A bank that is not listed can still be imported as a CSV file in **Banking › Import**.` },
  { id: 'art-reconcile', title: 'Match bank transactions to invoices', category: 'cat-bank-feeds', audience: 'customers', owner: 'kenji', team: 'Banking', verified: -201, plans: ['Team', 'Business'],
    summary: 'Tillbook suggests the invoice each payment belongs to. Confirm it or pick another.',
    body: `Open **Banking › To match**. For each payment Tillbook suggests the invoice it belongs to, from the amount and the reference.

## Confirm or pick another

Choose **Match** to confirm the suggestion, or **Find invoice** to pick another one. A matched invoice is marked paid on the payment date.

## A payment for two invoices

One payment matches one invoice. Match it to the larger invoice and record the rest as a part payment on the other.` },
  { id: 'art-invite-accountant', title: 'Invite your accountant', category: 'cat-team', audience: 'customers', owner: 'sofia', team: 'Support', verified: -80, plans: ['Team', 'Business'],
    summary: 'Give your accountant read access to invoices, payments and reports. An accountant does not take a seat.',
    body: `Open **Settings › Team** and choose **Invite**. Enter your accountant's email and pick the role **Accountant**.

## What the Accountant role can do

It reads invoices, payments, bank transactions and reports, and exports them. It changes nothing and cannot send invoices.

## Seats

The Team plan has 3 seats and the Business plan 10. An accountant does not take a seat.` },
  { id: 'art-vat-rates', title: 'Change the VAT rate of a product', category: 'cat-tax', audience: 'customers', owner: 'kenji', team: 'Billing', verified: -120, plans: PLANS,
    summary: 'Set a new VAT rate on a product from a date, so older invoices keep the old rate.',
    body: `Open **Products**, pick the product and choose **Change VAT rate**.

## From a date

Pick the date the new rate applies from. Invoices dated before it keep the old rate, drafts included.

## Reverse charge

For a business customer in another EU country with a valid VAT number, turn on **Reverse charge** in the customer. Their invoices show 0 % VAT and the reverse charge note.` },
  { id: 'art-change-plan', title: 'Change or cancel your plan', category: 'cat-subscription', audience: 'customers', owner: 'kenji', team: 'Billing', verified: -21, plans: PLANS, related: ['policy-refunds', 'faq-annual-refund'],
    summary: 'Prices of the Starter, Team and Business plans, and what happens when you upgrade, downgrade or cancel.',
    body: `Open **Settings › Plan** and choose **Change plan**.

## Prices

- **Starter**: €9 a month. One user, 20 invoices a month.
- **Team**: €29 a month. 3 users, unlimited invoices, bank feeds and recurring invoices.
- **Business**: €79 a month. 10 users, phone support and a first answer within 1 business hour on urgent tickets.

Paid yearly, each plan costs 10 months' price for 12 months.

## Upgrade

An upgrade applies at once. You pay the difference for the rest of the current period.

## Downgrade

A downgrade applies at the end of the current period. The features of the higher plan stay until then.

## Cancel

Choose **Cancel plan**. The account stays readable and you can export everything for 30 days. Whether a charge is refunded depends on the refund policy.` },
  { id: 'art-nordbank-delay', title: 'Known issue: Nordbank feeds arrive a day late', category: 'cat-bank-feeds', audience: 'internal', owner: 'kenji', team: 'Banking', verified: -3, plans: ['Team', 'Business'], related: ['proc-bank-feed-stopped'],
    summary: 'Since Nordbank changed its interface, its feeds arrive one business day late for some accounts. Nothing is lost.',
    body: `Since Nordbank changed its interface, its feeds arrive a day late for some accounts. The transactions are complete; only the timing is off.

## What customers see

Yesterday's transactions are missing in **Banking** in the morning and appear the next day.

## What to tell them

The transactions are not lost and arrive within one business day. They do not need to reconnect. Do not give a date for a fix: the bank has not given one.

## Tag the ticket

Tag it **nordbank-delay** and set P3. If transactions are missing for more than 2 business days, it is a different problem: follow the procedure Bank feed stopped updating.` },
]

const REFUNDS_32 = `This policy says when Tillbook refunds a charge for a Tillbook plan, who may grant a credit, and what the support team and the support agent may promise. Refunds our customers give their own clients are credit notes in their account (see Credit notes and refunds).

## Monthly plans

A customer on a monthly plan gets the last monthly charge back if they ask within 14 days of that charge. One refund per account in any 12 months. The account moves to read-only mode at once.

## Annual plans

A customer on an annual plan gets a full refund if they ask within 30 days of the charge. After 30 days there is no refund: the plan stays active until the end of the term, and we turn off the renewal so it is not charged again.

## Duplicate and wrong charges

A charge made twice, or a charge after the customer cancelled, is refunded in full, whatever its age. Check the cancellation date in **Billing › Invoices** of the admin panel before you refund.

## Goodwill credits

A credit goes on the next Tillbook invoice. It is never paid out.

- Up to €100: any member of the support team, with a note on the ticket.
- €101 to €500: the support lead approves.
- Over €500: the Head of Customer Operations approves.

## What we never refund

- Card fees on invoices our customers collect through a payment provider. The provider charges them, not Tillbook.
- Charges older than 12 months, except duplicates.
- Add-ons already used in the period, such as SMS reminders that were sent.

## How a refund is paid

Refunds go to the payment method of the charge, in 5 to 10 business days. We do not refund to another card or account.

> [!WARNING]
> The support agent never promises or confirms a refund or a credit. It explains this policy and hands the ticket to the billing queue with the date and the amount of the charge.`

interface PolicySpec { id: string; code: string; title: string; version: string; effective: number; review: number; approver: PersonKey; owner: PersonKey; team: string; customerSummary: string; body: Part[]; related: string[] }
const policies = (pic: Record<string, ImageValue>): PolicySpec[] => [
  { id: 'policy-refunds', code: 'POL-01', title: 'Refunds and credits', version: '3.2', effective: -41, review: 140, approver: 'jonas', owner: 'kenji', team: 'Billing', related: ['art-change-plan', 'faq-annual-refund', 'faq-client-refund'],
    customerSummary: 'Monthly plans: the last charge back if you ask within 14 days of it, once a year. Annual plans: a full refund within 30 days of the charge. A duplicate charge is always refunded. Refunds reach your card or account in 5 to 10 business days.',
    body: [REFUNDS_32] },
  { id: 'policy-escalation', code: 'POL-02', title: 'Escalation and response times', version: '2.0', effective: -130, review: 50, approver: 'jonas', owner: 'amara', team: 'Support', related: ['proc-account-takeover', 'proc-bank-feed-stopped'],
    customerSummary: 'We answer urgent problems within 2 business hours (1 hour on the Business plan) and questions within 8 business hours, Monday to Friday, 08:00 to 18:00 Central European Time. An outage gets an answer within 30 minutes, at any hour.',
    body: [`Every ticket gets a priority when it arrives. The priority sets the time to the first answer and who works on it.

## Priorities and first answers

- **P1, outage**: Tillbook is down, or no customer can send invoices or take payments. First answer within 30 minutes, at any hour.
- **P2, broken for one account**: a core feature fails for one customer: bank feed, card payments or sending invoices. First answer within 2 business hours, 1 business hour on the Business plan.
- **P3, question**: how to do something, or a problem with a workaround. First answer within 8 business hours.
- **P4, request**: a feature request or feedback. First answer within 3 business days.

## Business hours

Monday to Friday, 08:00 to 18:00 Central European Time, except public holidays in Czechia. Business plan customers can also call +420 555 010 200 in business hours.

## Tiers

- **Tier 1, support team**: every ticket starts here, including the tickets the support agent hands over.
- **Tier 2, product specialists**: billing, banking and tax. They can read the payment and bank feed logs.
- **Engineering on call**: P1 only. Page them in the incident channel, never by email.`,
    { ...pic.tiers, _key: 'tiers-diagram', caption: 'A ticket moves right when the tier before it cannot solve it.' },
    `## When to escalate to Tier 2

- The ticket is not solved after two replies.
- Numbers in the account look wrong: totals, VAT, bank balances.
- Money moved that should not have: a double charge, a payout that did not arrive.

## Escalate at once

Whatever the priority:

- A suspected account takeover: follow the procedure Suspected account takeover.
- A request about personal data: forward it under the data protection policy (POL-03).
- A legal threat, a chargeback notice or a question from the press: to the Head of Customer Operations.

## The support agent hands over

The AI support agent hands a ticket to Tier 1 when the customer asks for a person, after two answers that did not help, or when the question is about money back, account access or personal data. It tells the customer that a person takes over, and by when, from the first answer times above.`] },
  { id: 'policy-data-protection', code: 'POL-03', title: 'Data protection in support', version: '1.4', effective: -210, review: -9, approver: 'jonas', owner: 'priya', team: 'Privacy', related: ['policy-account-access'],
    customerSummary: 'Requests to see, correct, export or delete your personal data go to our privacy team, which answers within 30 days. A closed account is deleted after 30 days; invoices are kept for 10 years because tax law requires it.',
    body: [`Tillbook holds the invoices, customers and bank transactions of 41,000 businesses. This policy says what support may see, say and send. It follows the GDPR, and the privacy team owns it.

## What support may look at

Open a customer's account only for the ticket in front of you, and only the part the ticket is about. The admin panel logs every view with your name.

## What never goes into a ticket or a chat

- Bank account numbers, card numbers or bank login details.
- The names, addresses or invoices of our customer's own clients.
- Passwords, recovery codes or one-time codes, even when the customer sends them. Delete the message and tell them why.

## Requests about personal data

A request to see, correct, export or delete personal data is a data subject request.

1. Forward it to privacy@example.com within 1 business day, with the ticket link.
2. Tell the customer that the privacy team answers within 30 days.
3. Do not act on it yourself, even when it looks simple.

## Closing and deleting an account

A closed account is deleted 30 days after it closes. Invoices are kept for 10 years, because tax law requires it, and then deleted. Tell the customer both numbers when they close the account.

## Who is asking

Never confirm to anyone whether an email address has a Tillbook account. Answer account questions only to the account owner, checked under the account access policy (POL-04).

## The support agent

The AI support agent reads this knowledge base and the ticket, nothing else. It has no access to customer accounts, and it hands every request about personal data to a person.`] },
  { id: 'policy-account-access', code: 'POL-04', title: 'Account access and identity checks', version: '1.1', effective: -75, review: 105, approver: 'jonas', owner: 'amara', team: 'Security', related: ['proc-account-takeover', 'policy-data-protection'],
    customerSummary: 'For your security we change sign-in details only for the account owner, after a check. A new owner email or a reset of two-factor authentication needs a short video call with an ID.',
    body: [`Before you change anything about who can sign in to an account, check that you are talking to the account owner.

## Check the owner

The request must come from the owner's email address, and the person must tell you two of these:

- the amount of the last Tillbook invoice;
- the last 4 digits of the card on file;
- the month the account was created.

## What support may change after the check

- Resend the sign-in link, or the invitation of a team member.
- Remove a team member the owner names.

## What support never changes in a ticket

- The owner's email address. The owner changes it in **Settings › Account**, or Tier 2 changes it after a video call with an ID.
- Two-factor authentication. A reset needs a video call with an ID, by Tier 2, and takes up to 2 business days.

## A suspected takeover

Lock the account first, then ask questions: follow the procedure Suspected account takeover. A takeover is P1.`] },
]

/** [id, question, answer, category, audience, related] */
const FAQS: [string, string, string, string, 'customers' | 'internal', string[]][] = [
  ['faq-annual-refund', 'Can I get my money back for an annual plan after 30 days?',
    'No. An annual plan is refunded in full within 30 days of the charge. After that it stays active until the end of the term, and we turn off the renewal so you are not charged again.',
    'cat-subscription', 'customers', ['policy-refunds', 'art-change-plan']],
  ['faq-client-refund', 'A customer asks how to refund their own client. Is that a Tillbook refund?',
    'No. That is a credit note in their account: send them the article Credit notes and refunds. The refund policy (POL-01) covers only charges for Tillbook plans.',
    'cat-invoices', 'internal', ['art-credit-notes', 'policy-refunds']],
  ['faq-close-account', 'What happens to my invoices when I close my account?',
    'You can export everything for 30 days after you close the account. After 30 days the account is deleted. Invoices are kept for 10 years, as tax law requires, and then deleted.',
    'cat-subscription', 'customers', ['policy-data-protection', 'art-change-plan']],
  ['faq-edit-sent-invoice', 'Can I change an invoice I already sent?',
    'No: its number and amounts are already with your customer. Create a credit note from it, then send a new invoice with the right details.',
    'cat-invoices', 'customers', ['art-credit-notes']],
  ['faq-bank-not-listed', 'My bank is not in the list. What can I do?',
    'Import a CSV file from your bank in Banking › Import. Tillbook matches imported transactions like a feed. Tell us the bank: we add the banks with the most requests first.',
    'cat-bank-feeds', 'customers', ['art-connect-bank']],
  ['faq-nonprofit-discount', 'Do we give non-profits a discount?',
    'Yes: 30 % off the Team and Business plans for registered non-profits. The customer sends the registration document, the support lead approves it and applies the coupon NONPROFIT30. Never offer it unprompted, and the support agent never applies it.',
    'cat-subscription', 'internal', ['policy-refunds']],
]

interface ProcedureSpec { id: string; title: string; category: string; priority: string; escalateTo: string; symptom: string; body: string; owner: PersonKey; team: string; verified: number; related: string[] }
const PROCEDURES: ProcedureSpec[] = [
  { id: 'proc-bank-feed-stopped', title: 'Bank feed stopped updating', category: 'cat-bank-feeds', priority: 'P2', escalateTo: 'Tier 2 banking', owner: 'kenji', team: 'Banking', verified: -14,
    related: ['art-connect-bank', 'art-nordbank-delay', 'policy-escalation'],
    symptom: 'No new transactions in Banking for 2 business days or more.',
    body: `## Check

1. Open the account in the admin panel, **Banking › Feeds**. Note the status and the time of the last sync.
2. If the bank is Nordbank and the last sync is less than 2 business days old, it is the known delay: see Known issue: Nordbank feeds arrive a day late.
3. If the status is **Consent expired**, the 90-day consent ran out.

## Fix

- **Consent expired**: ask the owner to choose **Banking › Renew** and sign in at the bank. The feed loads the missed days.
- **Error BF-401**: the bank refused the login. Ask the owner to connect the account again.
- **Error BF-500, or no status**: do not ask the customer to do anything. Escalate.

## Escalate

Hand the ticket to Tier 2 banking with the bank, the status, the error code and the time of the last sync. Set P2.` },
  { id: 'proc-invoice-email', title: 'Invoice emails do not arrive', category: 'cat-invoices', priority: 'P3', escalateTo: 'Engineering on call', owner: 'sofia', team: 'Support', verified: -30,
    related: ['art-first-invoice', 'policy-escalation'],
    symptom: 'A customer says their client did not get an invoice email.',
    body: `## Check

1. Open the invoice in the admin panel and its **Email log**.
2. **Delivered**: the email reached the client's mail server. Ask the client to check spam, and to add invoices@example.com to their contacts.
3. **Bounced**: read the reason. A full mailbox or a wrong address is for the customer to fix.
4. **Suppressed**: the address bounced before, so we stopped sending to it.

## Fix

- A wrong address: correct it in the customer record, then choose **Resend**.
- **Suppressed**: remove the address in **Email › Suppressions** only when the customer confirms it works now.
- The client's mail server rejects our emails: suggest the customer sends the invoice link instead (**Copy link**).

## Escalate

Bounces for many customers within one hour are a P1: page engineering on call.` },
  { id: 'proc-account-takeover', title: 'Suspected account takeover', category: 'cat-team', priority: 'P1', escalateTo: 'Tier 2 billing', owner: 'amara', team: 'Security', verified: -48,
    related: ['policy-account-access', 'policy-escalation', 'policy-data-protection'],
    symptom: 'The owner did not make a change, invoices went out they did not send, the bank details on invoices changed, or a sign-in from a new country was followed by a change of the payout account.',
    body: `## First, lock the account

1. In the admin panel choose **Account › Lock**. This signs everyone out and stops outgoing invoices and payouts.
2. Set the ticket to P1 and assign it to Tier 2.

## Then

- Do not discuss the account with anyone until Tier 2 has checked the owner on a video call.
- Do not undo changes yourself. Tier 2 reads the audit log first.
- If invoices with changed bank details went out, Tier 2 tells the owner which clients received them, so they can warn them.

## The support agent

The support agent never handles a takeover. On any of the signs above it hands the ticket to a person at once and tells the customer that the team is on it.` },
]

/** [id, version, title, released (days from the seed), highlights, articles] */
const RELEASES: [string, string, string, number, string, string[]][] = [
  ['rel-4-0', '4.0', 'Tillbook 4.0: a new invoice editor', -110, `A faster invoice editor with line templates.\n\nCredit notes can be created from any sent invoice.`, ['art-credit-notes', 'art-first-invoice']],
  ['rel-4-1', '4.1', 'Tillbook 4.1: reminders on a schedule', -66, `Payment reminders can go out on their own, 3, 10 and 30 days after the due date.`, ['art-payment-reminders']],
]

// ------------------------------------------------------------------ the AI setup
const ANSWERING = `You answer questions for Tillbook's support team and its customers from this knowledge base. It is private: never repeat it outside the conversation it was asked in.

- Search first: search_documents with passages: true, in the published perspective. Drafts are not approved yet; never answer from one.
- Answer only from what you found. Cite each fact as { document, revision, passage }, and name the policy code (POL-01) when you use a policy.
- To a customer, quote only documents with the audience Customers, and a policy only through its field "What agents may tell customers". Internal documents decide what you do; never quote them.
- Never promise or confirm a refund, a credit, a discount or a date for a fix. Explain the policy and hand the ticket to a person.
- Hand the ticket to a person (escalation policy, POL-02) when the customer asks for one, after two answers that did not help, and at once for money back, account access, personal data or a suspected takeover.
- When nothing in the knowledge base answers the question, say so and hand it over. Do not guess.
- Write in the customer's language, in short sentences. Name buttons and menus exactly as the app shows them, in bold.`

const REFUND_CHECKLIST = `Use this for any question about money back, credits, discounts or cancelling a plan.

1. Read the published Refunds and credits policy (POL-01) with get_passages. Note its version.
2. Find the charge the customer means: the plan (monthly or annual), the date and the amount. If you do not know them, ask; do not guess.
3. Work out which section applies: Monthly plans (14 days, once in 12 months), Annual plans (30 days), Duplicate and wrong charges (always), What we never refund.
4. Tell the customer what the policy says, from "What agents may tell customers", and cite it.
5. Do not promise the outcome. Say that the billing team confirms it, and hand the ticket over with the plan, the charge date, the amount and the section you cited.
6. A credit, a discount (NONPROFIT30) or anything over the limits needs a person. Never apply one yourself.`

const POLICY_STYLE = `When you write or edit a policy:

- One topic per H2 heading, so each section is a passage agents can cite on its own.
- Numbers with their unit and their limit: "within 14 days of the charge", "up to €100", "first answer within 2 business hours".
- Say who decides: a role, never a person's name (people change; roles stay).
- Keep "What agents may tell customers" in plain words, at most 400 characters, with no internal limits or approval steps.
- A change of rules is a new version: raise the version, set the date it applies from, and leave the draft for the approver. Never publish a policy.`

const ARTICLE_STYLE = `When you write or edit a help article:

- Second person, present tense. One task per article; each step group under its own H2.
- Name buttons and menus exactly as the app shows them, in bold: **Banking › To match**.
- Set lastVerified only when someone checked the steps in the app.
- Never promise a release date. Leave your change as a draft: a person publishes.`

// ------------------------------------------------------------------ the project
export const agentKnowledge: UseCase = {
  key: 'agent-knowledge', case: 'ai-agents', name: 'Agent knowledge base',
  summary: 'Tillbook\'s private support knowledge base: policies, help articles, FAQ entries and procedures that an AI support agent searches over MCP and cites by passage, with project AI instructions and a read-only agent token. Nothing is public.',
  private: true,
  modules: ['ai', 'agents', 'workspace.comments', 'mcp_servers'],
  pins: ['query', 'schema'],
  members: { amara: 'editor', kenji: 'editor', sofia: 'contributor', priya: 'admin', jonas: 'admin', elif: 'developer', ines: 'viewer' },
  settings: { timeZone: 'Europe/Prague' },
  async seed(k) {
    const pid = k.project.id
    k.schema(KNOWLEDGE_SCHEMA)
    const pic = await k.pictures({ tiers: { svg: TIERS_SVG, width: 1600, height: 640, title: 'Escalation tiers',
      alt: 'Four boxes from left to right: the AI support agent, Tier 1 support team, Tier 2 billing, banking and tax specialists, and engineering on call for P1 only, joined by arrows.' } }, { private: true })
    const dpa = await k.pdfFile(`${COMPANY} data processing agreement, version 2.1`, 'tillbook-dpa-2-1.pdf', { private: true })

    // The people's knowledge base, published by the people who own each part.
    k.publish(CATEGORIES.map(([id, title, description]): Doc => ({ _id: id, _type: 'category', title, slug: slug(id.replace('cat-', '')), description })), 'amara')
    const POLICIES = policies(pic)
    const allDocs: Doc[] = [
      ...ARTICLES.map((a): Doc => ({ _id: a.id, _type: 'article', title: a.title, slug: slug(a.id.replace('art-', '')), category: refTo(a.category),
        audience: a.audience, summary: a.summary, body: rich(a.body), plans: a.plans, owner: userRef(k, a.owner), team: a.team, lastVerified: k.day(a.verified),
        ...(a.related ? { related: a.related.map((r) => k.ref(r)) } : {}) })),
      ...POLICIES.map((p): Doc => ({ _id: p.id, _type: 'policy', title: p.title, code: p.code, slug: slug(p.id.replace('policy-', '')), customerSummary: p.customerSummary,
        body: rich(...p.body), related: p.related.map((r) => k.ref(r)), version: p.version, effectiveFrom: k.day(p.effective), nextReview: k.day(p.review),
        approver: userRef(k, p.approver), owner: userRef(k, p.owner), team: p.team, ...(p.id === 'policy-data-protection' ? { attachment: dpa } : {}) })),
      ...FAQS.map(([id, question, answer, category, audience, related]): Doc => ({ _id: id, _type: 'faq', question, answer, category: refTo(category), audience,
        related: related.map((r) => k.ref(r)) })),
      ...PROCEDURES.map((p): Doc => ({ _id: p.id, _type: 'procedure', title: p.title, slug: slug(p.id.replace('proc-', '')), category: refTo(p.category),
        symptom: p.symptom, priority: p.priority, escalateTo: p.escalateTo, body: rich(p.body), related: p.related.map((r) => k.ref(r)),
        owner: userRef(k, p.owner), team: p.team, lastVerified: k.day(p.verified) })),
    ]
    // References between the documents (related) resolve because they are written in one batch.
    k.publish(allDocs, 'amara')
    k.publish(RELEASES.map(([id, version, title, released, highlights, articles]): Doc => ({ _id: id, _type: 'releaseNote', version, title, releasedAt: k.day(released),
      highlights: rich(highlights), articles: articles.map((a) => k.ref(a)) })), 'kenji')

    // Work in progress. Release 4.2 is five days out: the matching article is rewritten for split payments, and its
    // release note is a draft. Agents read the published versions until a person publishes these.
    k.actions([{ actionType: 'edit', id: 'art-reconcile', patch: { set: {
      summary: 'Tillbook suggests the invoices each payment belongs to. Confirm them, pick others, or split one payment across several invoices.',
      body: rich(`Open **Banking › To match**. For each payment Tillbook suggests the invoices it belongs to, from the amount and the reference.

## Confirm or pick another

Choose **Match** to confirm the suggestion, or **Find invoice** to pick another one. A matched invoice is marked paid on the payment date.

## Split a payment

A payment for two or more invoices is matched to all of them. Choose **Split**, pick the invoices and enter the amount for each. The amounts must add up to the payment.

## Undo a match

Open the payment and choose **Unmatch**. The invoice goes back to unpaid.`),
    } } }], 'kenji')
    k.draft([{ _id: 'rel-4-2', _type: 'releaseNote', version: '4.2', title: 'Tillbook 4.2: split payments and a VAT report', releasedAt: k.day(5),
      highlights: rich(`## Split a payment across invoices

One bank payment can be matched to several invoices. Choose **Split** in **Banking › To match** and enter the amounts.

## Quarterly VAT report

**Reports › VAT** sums the VAT of every invoice and credit note in a quarter, ready for your return.`),
      articles: [k.ref('art-reconcile'), k.ref('art-vat-rates')] }], 'kenji')
    // A newer version of a published policy, waiting for its approver: the monthly refund window grows from 14 to 21 days.
    k.actions([{ actionType: 'edit', id: 'policy-refunds', patch: { set: {
      version: '3.3', effectiveFrom: k.day(14),
      customerSummary: 'Monthly plans: the last charge back if you ask within 21 days of it, once a year. Annual plans: a full refund within 30 days of the charge. A duplicate charge is always refunded. Refunds reach your card or account in 5 to 10 business days.',
      body: rich(REFUNDS_32.replace('within 14 days of that charge', 'within 21 days of that charge')),
    } } }], 'kenji')
    // A new FAQ entry Sofia drafted from this week's tickets.
    k.draft([{ _id: 'faq-vat-report', _type: 'faq', question: 'Where do I find the quarterly VAT report?', category: refTo('cat-tax'), audience: 'customers',
      answer: 'From release 4.2, in Reports › VAT. Pick the quarter; the report sums the VAT of every invoice and credit note dated in it. Choose Export CSV to send it to your accountant.',
      related: [k.ref('art-vat-rates')] }], 'sofia')

    // The AI setup: the module on for the team, the built-in assistant, and the house rules every AI gets.
    k.app.admin.updateProject(pid, { settings: { ai: { ...defaultAiSettings(), enabled: true, roles: ['owner', 'admin', 'editor'] } } as never })
    setBuiltin(k.app, pid, 'assistant', { name: 'Support assistant', enabled: true })
    k.instruction({ slug: 'answer-from-the-knowledge-base', title: 'Answer from the knowledge base', body: ANSWERING })
    k.instruction({ slug: 'refund-questions', title: 'Refund and credit questions', activation: 'on_request', body: REFUND_CHECKLIST,
      description: 'Read before you answer anything about money back, credits, discounts or cancelling a plan: the steps, what to ask and when to hand over.' })
    k.instruction({ slug: 'policy-writing', title: 'Writing policies', activation: 'auto', appliesTo: { types: ['policy'] }, body: POLICY_STYLE })
    k.instruction({ slug: 'help-article-style', title: 'Help article style', activation: 'auto', appliesTo: { types: ['article'] }, body: ARTICLE_STYLE })

    // The support agent: an external MCP client (the support desk's bot) with its own token. It reads the knowledge
    // types and writes nothing. The secret is not kept: an admin makes a new one in Settings › API for real use.
    k.app.admin.createToken({ projectId: pid, label: 'Support agent (read-only)', permissions: ['content:read'], datasets: ['production'],
      types: { read: KNOWLEDGE_TYPES, write: null }, createdBy: k.owner.id })
    // The chat in the app: an MCP server of its own, with the customers' part of the knowledge base only.
    seedMcpServer(k.app, pid, k.owner, CUSTOMER_ANSWERS)
    // A custom agent that keeps the knowledge base fresh: off, with a small budget, drafts only.
    if (k.enabled('agents')) createAgent(k.app, k.ctx.access, {
      slug: 'freshness-reviewer', name: 'Freshness reviewer', role: 'contributor', enabled: false, autonomy: 'approve',
      description: 'Every Monday: finds help articles and procedures not checked for 120 days, compares them with the latest release notes and drafts fixes.',
      instructions: 'Each Monday, list the help articles and procedures whose lastVerified is more than 120 days ago, and the release notes of the last 90 days. For each stale document, read its passages and the release notes that link it. If a release changed what the steps say, draft the fix with edit_document and leave lastVerified as it is: a person checks the steps in the app. Never edit a policy, never publish. Report which documents you changed, citing the release note passage that made the change necessary.',
      scope: { datasets: ['production'], types: { read: ['*'], write: ['article', 'procedure'] } },
      tools: { toolsets: ['core'], deny: ['delete_document', 'publish', 'unpublish'] },
      budget: { limitUsd: 1, period: 'day' }, limits: { maxRunUsd: 0.25, runsPerDay: 2, maxWritesPerRun: 6 },
    })

    k.structure({ title: 'Knowledge base', items: [
      { kind: 'type', type: 'policy', title: 'Policies', icon: 'shield-check', ordering: [{ field: 'code', direction: 'asc' }] },
      { kind: 'type', type: 'article', title: 'Help articles', icon: 'book-open', ordering: [{ field: 'title', direction: 'asc' }] },
      { kind: 'type', type: 'faq', title: 'FAQ', icon: 'message-circle-question' },
      { kind: 'type', type: 'procedure', title: 'Procedures', icon: 'list-checks', ordering: [{ field: 'priority', direction: 'asc' }] },
      { kind: 'divider', title: 'For the support team' },
      { kind: 'list', id: 'internal-only', title: 'Internal only', icon: 'lock', types: ['article', 'faq'], filter: '_type in ["article", "faq"] && audience == "internal"' },
      { kind: 'list', id: 'policies-due', title: 'Policies due for review', icon: 'calendar-clock', types: ['policy'], filter: '_type == "policy" && nextReview < now()', ordering: [{ field: 'nextReview', direction: 'asc' }] },
      { kind: 'divider' },
      { kind: 'type', type: 'releaseNote', title: 'Release notes', icon: 'rocket', ordering: [{ field: 'releasedAt', direction: 'desc' }] },
      { kind: 'type', type: 'category', title: 'Categories', icon: 'folder' },
    ] })
    k.views({
      'policy-register': { type: 'policy', name: 'Register', kind: 'table', columns: ['code', 'version', 'effectiveFrom', 'nextReview', 'approver', 'team'], sort: [{ field: 'code', dir: 'asc' }] },
      'article-check-first': { type: 'article', name: 'Check first', kind: 'table', columns: ['category', 'audience', 'plans', 'owner', 'lastVerified'], sort: [{ field: 'lastVerified', dir: 'asc' }] },
      'article-by-audience': { type: 'article', name: 'By audience', kind: 'board', groupBy: 'audience', columns: ['category', 'lastVerified'] },
      'faq-list': { type: 'faq', name: 'All questions', kind: 'list', columns: ['category', 'audience'], sort: [{ field: 'question', dir: 'asc' }] },
      'procedure-by-priority': { type: 'procedure', name: 'By priority', kind: 'board', groupBy: 'priority', columns: ['escalateTo', 'lastVerified'] },
    }, {
      policy: { description: 'The rules the support team and its agents follow. Agents cite the published version by its code; a new version waits as a draft for its approver.' },
      article: { description: 'One task per article. Customer articles may be quoted to customers; internal ones guide the team and the agent.' },
    })

    k.comment('policy-refunds', [
      { by: 'kenji', body: `Draft 3.3 moves the monthly refund window from 14 to 21 days, from ${k.day(14)}. @admin can you approve it before then? Until it is published, the support agent keeps citing 3.2.`, field: 'body' },
      { by: 'jonas', body: 'Agreed in the ops meeting. Publish it the Monday before it applies, so the team and the agent switch on the same day.' },
      { by: 'amara', body: 'I will brief Tier 1 that morning and update the refund macro.' },
    ])
    k.comment('art-nordbank-delay', [
      { by: 'sofia', body: 'Three tickets today asked when it will be fixed. Can we say "this month"?' },
      { by: 'kenji', body: 'No: Nordbank has not given a date, and the agent would repeat whatever we write here. Keep it as it is.' },
    ])
    k.askReview('kenji', { id: 'policy-refunds', type: 'policy', title: 'Refunds and credits' }, `Version 3.3 is ready: the monthly window goes from 14 to 21 days on ${k.day(14)}. Nothing else changes.`)
    k.askReview('kenji', { id: 'art-reconcile', type: 'article', title: 'Match bank transactions to invoices' }, 'Rewritten for split payments in 4.2. It should go live with the release note.')

    // The dashboard: what the project is (no picture: its only one is a private file), then the knowledge base's health.
    k.dashboard({
      intro: {
        eyebrow: COMPANY, title: 'A private knowledge base for an AI support agent', layout: 'none', tone: 'brand',
        body: 'Tillbook is an invoicing app. Its support team keeps policies, help articles, FAQ entries and procedures here, and its AI support agent reads them over MCP with a read-only token, citing each answer passage by passage. Nothing is public.\n\n- **Open a policy** to see the writing canvas: what agents may tell customers under the title, the version and its approver in the sidebar.\n- **Refunds and credits** has a new version waiting for its approver. Until it is published, agents cite the old one.',
        ctas: [{ label: 'Open the policies', url: 'content/policy' }, { label: 'Refunds and credits', url: 'content/policy/policy-refunds' }],
      },
      sections: [
        { key: 'knowledge', title: 'Knowledge base', widgets: [
          { key: 'check-first', widget: 'query', width: 12, title: 'Help articles, oldest check first', settings: { view: 'article-check-first', display: 'table', limit: 5 } },
          { key: 'audience', widget: 'query', width: 6, title: 'Help articles by audience', settings: { view: 'article-by-audience', display: 'chart' } },
          { key: 'recent', widget: 'recently-edited', width: 6, settings: { limit: 6 } },
        ] },
        { key: 'agents', title: 'Agents and you', widgets: [
          { key: 'agent-runs', widget: 'agent-activity', width: 6 },
          { key: 'comments', widget: 'comments-for-you', width: 6 },
        ] },
      ],
    })
  },
}
