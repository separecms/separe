// The use case "Documentation sites and knowledge bases" (separe.dev/use-cases/docs): the product docs of Ledgerline,
// an invented invoicing app. Docs pages form a page tree whose path is the URL (/invoices/recurring-invoices); each page
// has an owner and a review date, links related pages and is listed in the release notes that changed it. Readers
// answer "Was this page helpful?" through a form whose answers link to the page. The team reorganises the docs during
// the seed (a page moves, a section is renamed) and automatic redirects keep the old URLs; three more redirects are
// kept by hand for the old help centre. The next version's pages wait in a scheduled release.
// The model and the content follow the use-case page (separe-web, cases/docs.ts, scripts/use-case-shots/docs.mjs).
import { defineForm } from '../../../../sdk/forms.js'
import type { MemberDef, SchemaDefinition, TypeDef } from '../../../schema/types.ts'
import { releases } from '../../../releases/service.ts'
import { treeService } from '../../../tree/service.ts'
import type { Doc, ImageValue, PersonKey, UseCase } from './kit.ts'

const SITE = 'Ledgerline docs'
const SITE_URL = 'https://docs.example.com'

// ------------------------------------------------------------------ the schema
/** What the text of docs pages and release notes may link and mention: other docs pages (`doc:<id>`). */
const DOC_LINKS = [{ type: 'docPage' }]
const DOC_BLOCK: MemberDef = { type: 'block', of: [{ type: 'mention', to: DOC_LINKS }], options: { links: { internal: { to: DOC_LINKS } } } } as MemberDef

/** The review fields of the content review guide (docs/guides/content-review.md), on the Review tab. */
const REVIEW_FIELDS = [
  { name: 'owner', type: 'user', group: 'review', description: 'Who keeps this page correct.' },
  { name: 'lastReviewed', type: 'date', title: 'Last reviewed', group: 'review', fieldset: 'dates' },
  { name: 'reviewBy', type: 'date', title: 'Review by', group: 'review', fieldset: 'dates', description: 'Review the page by this day.',
    validation: { required: { field: 'owner', op: 'notEmpty' }, level: 'warning' } },
  { name: 'reviewOverdue', type: 'formula', title: 'Review overdue', group: 'review',
    options: { expression: 'defined(reviewBy) && reviewBy < now()', returns: 'boolean' } },
]

const VERSIONS = ['4.0', '4.1', '4.2', '4.3']
const PAGE_TYPES = [
  { value: 'overview', title: 'Overview' },
  { value: 'how-to', title: 'How-to' },
  { value: 'reference', title: 'Reference' },
  { value: 'troubleshooting', title: 'Troubleshooting' },
]

const DOC_PAGE = {
  name: 'docPage', type: 'document', title: 'Docs page', icon: 'book-open', tree: { maxDepth: 4 },
  description: 'A page of the Ledgerline docs. Its place in the tree sets its URL: a page under Invoices is /invoices/<slug>. Moving a page or renaming a section keeps the old URL as a redirect.',
  groups: [
    { name: 'content', title: 'Content', default: true },
    { name: 'links', title: 'Links' },
    { name: 'review', title: 'Review' },
  ],
  fieldsets: [
    { name: 'facts', title: 'Applies to', description: 'The version that added the feature, what kind of page this is and the plans that have it.', columns: 3 },
    { name: 'dates', title: 'Review dates', columns: 2 },
  ],
  // A docs page reads like an article: the title, the summary as the lead and the text on the canvas, where the page
  // sits and who keeps it correct in the sidebar. The Links and Review tabs keep their own forms.
  editor: {
    mode: 'article', title: 'title', lead: 'summary', body: 'body', image: null,
    panels: [
      { name: 'page', title: 'Page', group: 'content', fields: ['slug', 'parent', 'pageType', 'since', 'plans'] },
      { name: 'review', title: 'Review', group: 'content', description: 'Who keeps this page correct, and by when it is checked again.', fields: ['owner', 'lastReviewed', 'reviewBy', 'reviewOverdue'] },
      { name: 'links', title: 'Search terms and related pages', position: 'below', group: 'content', fields: ['searchTerms', 'related'], collapsed: true },
    ],
  },
  preview: { select: { title: 'title', subtitle: 'summary' } },
  orderings: [
    { name: 'review', title: 'Review date, oldest first', by: [{ field: 'reviewBy', direction: 'asc' }] },
    { name: 'title', title: 'Title', by: [{ field: 'title', direction: 'asc' }] },
  ],
  fields: [
    { name: 'title', type: 'string', group: 'content', validation: { required: true, max: 80 } },
    { name: 'slug', type: 'slug', group: 'content', options: { source: 'title' }, validation: { required: true } },
    { name: 'summary', type: 'text', group: 'content', options: { rows: 2, search: { weight: 6 } },
      description: 'One or two sentences. Search and llms.txt show it.', validation: { max: 200, level: 'warning' } },
    { name: 'since', type: 'string', title: 'Since version', group: 'content', fieldset: 'facts', options: { list: VERSIONS } },
    { name: 'pageType', type: 'string', title: 'Page type', group: 'content', fieldset: 'facts', initialValue: 'how-to', options: { list: PAGE_TYPES } },
    { name: 'plans', type: 'array', title: 'Available on', group: 'content', fieldset: 'facts', of: [{ type: 'string' }], options: { list: ['Starter', 'Business', 'Enterprise'] } },
    { name: 'body', type: 'array', group: 'content', of: [
      DOC_BLOCK,
      { type: 'image', name: 'screenshot', title: 'Screenshot', fields: [
        { name: 'alt', type: 'string', validation: { required: true, message: 'Describe the screen for readers who cannot see it' } },
        { name: 'caption', type: 'string' },
      ] },
      { type: 'callout' }, { type: 'code' }, { type: 'table' },
    ] },
    { name: 'searchTerms', type: 'array', title: 'Search terms', group: 'links', of: [{ type: 'string' }], options: { layout: 'tags', search: { weight: 4 } },
      description: 'Other words readers type for this page (bill, receipt). Search finds the page by them; the page does not show them.' },
    { name: 'related', type: 'array', title: 'Related pages', group: 'links', of: [{ type: 'reference', to: [{ type: 'docPage' }] }],
      validation: { max: 5 }, inverse: { name: 'relatedFrom', title: 'Related from' } },
    ...REVIEW_FIELDS,
  ],
}

const RELEASE_NOTE = {
  name: 'releaseNote', type: 'document', title: 'Release note', icon: 'megaphone',
  description: 'What changed in a Ledgerline version, with the docs pages that changed. Each page lists its release notes under Release notes.',
  preview: { select: { title: 'version', subtitle: 'summary' } },
  orderings: [{ name: 'newest', title: 'Newest', by: [{ field: 'releasedOn', direction: 'desc' }] }],
  fields: [
    { name: 'version', type: 'string', validation: { required: true, regex: '^\\d+\\.\\d+(\\.\\d+)?$', message: 'A version such as 4.2 or 4.2.1' } },
    { name: 'slug', type: 'slug', options: { source: 'version' }, validation: { required: true } },
    { name: 'releasedOn', type: 'date', title: 'Released on', validation: { required: true } },
    { name: 'summary', type: 'text', options: { rows: 2 }, validation: { max: 200, level: 'warning' } },
    { name: 'body', type: 'array', of: [DOC_BLOCK, { type: 'callout' }] },
    { name: 'pages', type: 'array', title: 'Pages that changed', of: [{ type: 'reference', to: [{ type: 'docPage' }] }],
      inverse: { name: 'releaseNotes', title: 'Release notes' } },
  ],
}

const DOCS_SETTINGS = {
  name: 'docsSettings', type: 'document', title: 'Docs settings', icon: 'settings', singleton: true, options: { comments: false },
  description: 'The name of the docs site, the banner above every page and where readers get help.',
  fieldsets: [{ name: 'banner', title: 'Banner', description: 'A line above every page. Leave the text empty to hide it.' }],
  fields: [
    { name: 'siteName', type: 'string', title: 'Site name', validation: { required: true } },
    { name: 'announcement', type: 'string', fieldset: 'banner', description: 'A banner above every page. Empty hides it.', validation: { max: 120 } },
    { name: 'announcementLink', type: 'reference', title: 'Banner links to', fieldset: 'banner', to: [{ type: 'docPage' }] },
    { name: 'supportEmail', type: 'email', title: 'Support email' },
    { name: 'statusPage', type: 'url', title: 'Status page' },
  ],
}

export const PAGE_FEEDBACK = defineForm({
  name: 'pageFeedback', title: 'Page feedback', icon: 'thumbs-up',
  description: 'Answers to "Was this page helpful?" at the bottom of every docs page. Each answer names its page; the page owner follows up.',
  fields: [
    { name: 'page', type: 'reference', title: 'Page', to: 'docPage', required: true },
    { name: 'helpful', type: 'select', title: 'Was this page helpful?', required: true, options: ['Yes', 'No'] },
    { name: 'comment', type: 'text', title: 'What was missing?', max: 1000 },
  ],
}) as unknown as TypeDef

export const DOCS_SCHEMA: SchemaDefinition = { types: [DOC_PAGE, RELEASE_NOTE, DOCS_SETTINGS, PAGE_FEEDBACK] as TypeDef[] }

// ------------------------------------------------------------------ drawn screenshots of the (invented) app
const W = 1600, H = 1000
const FONT = 'font-family="Helvetica, Arial, sans-serif"'
const text = (x: number, y: number, s: string, size = 22, fill = '#1f2933', weight = 400) => `<text x="${x}" y="${y}" ${FONT} font-size="${size}" font-weight="${weight}" fill="${fill}">${s}</text>`
/** The app's frame: the top bar and the sidebar with one item active. */
const appFrame = (active: number) => `<rect width="${W}" height="${H}" fill="#f4f6f8"/><rect width="${W}" height="72" fill="#14324a"/>${text(40, 46, 'Ledgerline', 26, '#ffffff', 700)}
  <rect y="72" width="260" height="${H - 72}" fill="#ffffff"/><rect x="259" y="72" width="1" height="${H - 72}" fill="#dde3e8"/>
  ${['Dashboard', 'Invoices', 'Customers', 'Payments', 'Reports', 'Settings'].map((s, i) => `${i === active ? `<rect x="16" y="${100 + i * 52}" width="228" height="40" rx="8" fill="#e6f0f7"/>` : ''}${text(40, 127 + i * 52, s, 20, i === active ? '#14324a' : '#52606d', i === active ? 700 : 400)}`).join('')}`
const field = (x: number, y: number, w: number, label: string, value: string) => `${text(x, y, label, 17, '#52606d')}<rect x="${x}" y="${y + 12}" width="${w}" height="48" rx="6" fill="#ffffff" stroke="#c5ced6" stroke-width="2"/>${text(x + 16, y + 44, value, 20)}`
const button = (x: number, y: number, w: number, label: string, primary = true) => `<rect x="${x}" y="${y}" width="${w}" height="46" rx="8" fill="${primary ? '#1d6fa5' : '#ffffff'}" stroke="#1d6fa5" stroke-width="2"/>${text(x + 20, y + 30, label, 19, primary ? '#ffffff' : '#1d6fa5', 600)}`

const PICTURES = {
  recurring: { title: 'Make recurring dialog', alt: 'The Make recurring dialog over an invoice: Repeats every month, first copy on the 1st, no end date, and the buttons Cancel and Save schedule.',
    svg: `${appFrame(1)}<rect x="300" y="110" width="1260" height="850" rx="10" fill="#ffffff" stroke="#dde3e8"/>${text(340, 170, 'Invoice 0142 · Brightline Architects', 28, '#1f2933', 700)}
      ${[0, 1, 2].map((i) => `<rect x="340" y="${220 + i * 60}" width="1180" height="44" fill="${i % 2 ? '#f4f6f8' : '#ffffff'}"/>`).join('')}
      <rect width="${W}" height="${H}" fill="#0b1720" opacity="0.45"/>
      <rect x="480" y="190" width="640" height="560" rx="14" fill="#ffffff"/>${text(520, 250, 'Make recurring', 30, '#1f2933', 700)}
      ${field(520, 300, 560, 'Repeats', 'Every month')}${field(520, 400, 270, 'First copy', '1st of next month')}${field(810, 400, 270, 'Ends', 'Never')}
      ${text(520, 540, 'Each copy gets the next invoice number.', 19, '#52606d')}${button(740, 650, 140, 'Cancel', false)}${button(900, 650, 180, 'Save schedule')}` },
  bank: { title: 'Bank details settings', alt: 'Settings, Payments, Bank details: the account holder, IBAN and BIC fields, the payment reference format and a Save button.',
    svg: `${appFrame(5)}${text(300, 140, 'Settings', 34, '#1f2933', 700)}
      ${['Company', 'Invoices', 'Payments', 'Team', 'Plan'].map((s, i) => `${text(300 + i * 150, 200, s, 20, i === 2 ? '#1d6fa5' : '#52606d', i === 2 ? 700 : 400)}`).join('')}<rect x="600" y="212" width="96" height="4" fill="#1d6fa5"/>
      <rect x="300" y="250" width="1260" height="640" rx="10" fill="#ffffff" stroke="#dde3e8"/>${text(340, 310, 'Bank details', 26, '#1f2933', 700)}
      ${field(340, 350, 560, 'Account holder', 'Brightline Studio Ltd')}${field(340, 450, 560, 'IBAN', 'DE89 3704 0044 0532 0130 00')}${field(940, 450, 300, 'BIC', 'COBADEFFXXX')}
      ${field(340, 550, 560, 'Payment reference', 'Invoice number')}${text(340, 690, 'Printed on every invoice below the total.', 19, '#52606d')}${button(340, 780, 120, 'Save')}` },
  reminders: { title: 'Payment reminder schedule', alt: 'The reminder schedule: a first reminder 3 days before the due date, one on the due date and one 7 days after it, each with its own email text.',
    svg: `${appFrame(5)}${text(300, 140, 'Payment reminders', 34, '#1f2933', 700)}${text(300, 185, 'Sent from billing@ in your company name. Paid invoices are skipped.', 20, '#52606d')}
      <rect x="380" y="320" width="1080" height="6" rx="3" fill="#c5ced6"/>
      ${[['3 days before', 'Friendly reminder', 380], ['On the due date', 'Due today', 920], ['7 days after', 'Overdue notice', 1460]].map(([when, label, x]) => `<circle cx="${x}" cy="323" r="18" fill="#1d6fa5"/>${text(Number(x) - 70, 290, String(when), 20, '#1f2933', 700)}
        <rect x="${Number(x) - 150}" y="380" width="300" height="200" rx="10" fill="#ffffff" stroke="#dde3e8"/>${text(Number(x) - 125, 430, String(label), 21, '#1f2933', 700)}
        <rect x="${Number(x) - 125}" y="460" width="250" height="12" rx="6" fill="#e4e9ee"/><rect x="${Number(x) - 125}" y="490" width="210" height="12" rx="6" fill="#e4e9ee"/><rect x="${Number(x) - 125}" y="520" width="230" height="12" rx="6" fill="#e4e9ee"/>`).join('')}
      ${button(300, 680, 200, 'Add reminder', false)}${button(520, 680, 120, 'Save')}` },
} satisfies Record<string, { title: string; alt: string; svg: string }>

// ------------------------------------------------------------------ the content (invented)
/** [id, title, parent, slug, summary, since, page type, owner, last reviewed (days), review by (days)]. The order is the tree's. */
type PageRow = [string, string, string | null, string, string, string, string, PersonKey, number, number]
const PAGES: PageRow[] = [
  ['get-started', 'Get started', null, 'get-started', 'Set up Ledgerline for your firm in an afternoon: your account, your team and your customers.', '4.0', 'overview', 'priya', -40, 140],
  ['create-account', 'Create your account', 'get-started', 'create-account', 'Sign up, confirm your email and add your company details and logo.', '4.0', 'how-to', 'priya', -40, 140],
  ['invite-team', 'Invite your team', 'get-started', 'invite-team', 'Give colleagues their own login and choose what each of them may see.', '4.0', 'how-to', 'kenji', -200, -15],
  ['import-customers', 'Import customers from a spreadsheet', 'get-started', 'import-customers', 'Upload a CSV of customers and match its columns to Ledgerline fields.', '4.1', 'how-to', 'lena', -60, 120],
  ['invoices', 'Invoices', null, 'invoices', 'Create, send and follow up invoices, one-off or recurring.', '4.0', 'overview', 'priya', -20, 160],
  ['create-invoice', 'Create an invoice', 'invoices', 'create-invoice', 'Pick a customer, add lines and send the invoice as a PDF or a payment link.', '4.0', 'how-to', 'priya', -20, 160],
  ['recurring-invoices', 'Recurring invoices', 'invoices', 'recurring-invoices', 'Send the same invoice every week, month or year, and stop it when the contract ends.', '4.1', 'how-to', 'kenji', -150, -4],
  ['credit-notes', 'Credit notes', 'invoices', 'credit-notes', 'Cancel an invoice in full or in part, and keep the numbering your tax office expects.', '4.0', 'how-to', 'lena', -30, 150],
  ['payment-reminders', 'Payment reminders', 'invoices', 'payment-reminders', 'Remind customers before and after the due date, in your own words.', '4.2', 'how-to', 'priya', -5, 175],
  ['payments', 'Payments', null, 'payments', 'Take card payments and bank transfers, and match them to invoices.', '4.0', 'overview', 'kenji', -90, 90],
  ['card-payments', 'Card payments', 'payments', 'card-payments', 'Let customers pay an invoice by card from the payment link.', '4.0', 'how-to', 'kenji', -90, 90],
  ['bank-transfers', 'Bank transfers', 'payments', 'bank-transfers', 'Show your bank details and a payment reference on every invoice.', '4.0', 'how-to', 'kenji', -240, -32],
  // Moved under Integrations during the seed (its old URL becomes an automatic redirect).
  ['accounting-export', 'Accounting export', 'payments', 'accounting-export', 'Export invoices and payments for your accountant as CSV or DATEV.', '4.1', 'reference', 'lena', -45, 135],
  ['taxes', 'Taxes', null, 'taxes', 'VAT rates, reverse charge and tax reports for the countries Ledgerline supports.', '4.0', 'overview', 'lena', -100, 80],
  ['vat-rates', 'VAT rates', 'taxes', 'vat-rates', 'Set standard and reduced rates per product, and the rate for each customer country.', '4.0', 'reference', 'lena', -100, 80],
  ['reverse-charge', 'Reverse charge', 'taxes', 'reverse-charge', 'Invoice business customers in other EU countries without VAT, with the required note.', '4.0', 'how-to', 'lena', -400, -120],
  ['integrations', 'Integrations', null, 'integrations', 'Connect Ledgerline to your bank, your shop and your own tools.', '4.0', 'overview', 'priya', -10, 170],
  ['webhooks', 'Webhooks', 'integrations', 'webhooks', 'Get a request on your server when an invoice is paid, overdue or cancelled.', '4.1', 'reference', 'priya', -10, 170],
  ['api-keys', 'API keys', 'integrations', 'api-keys', 'Create a key for a script or an integration, and revoke it when it is no longer used.', '4.0', 'how-to', 'kenji', -180, -2],
  // Renamed to the slug "billing" during the seed (the section and its two pages get automatic redirects).
  ['account', 'Account and billing', null, 'account', 'Your plan, your invoices from Ledgerline and how to close the account.', '4.0', 'overview', 'priya', -70, 110],
  ['plans', 'Plans and billing', 'account', 'plans', 'What each plan includes and how to change plans in the middle of a month.', '4.0', 'reference', 'priya', -70, 110],
  ['close-account', 'Close your account', 'account', 'close-account', 'Export your data first, then close the account. Invoices stay downloadable for 30 days.', '4.0', 'how-to', 'priya', -310, -60],
]

/** The plans that have a feature (every page not listed here: all three). */
const PLANS: Record<string, string[]> = {
  'recurring-invoices': ['Business', 'Enterprise'], 'payment-reminders': ['Business', 'Enterprise'], 'accounting-export': ['Business', 'Enterprise'],
  webhooks: ['Business', 'Enterprise'], 'api-keys': ['Business', 'Enterprise'], 'import-customers': ['Starter', 'Business', 'Enterprise'],
}
const SEARCH_TERMS: Record<string, string[]> = {
  'create-invoice': ['bill', 'new invoice', 'send invoice'], 'recurring-invoices': ['subscription', 'retainer', 'repeat invoice', 'standing order'],
  'credit-notes': ['refund', 'cancel invoice', 'credit memo'], 'payment-reminders': ['dunning', 'overdue', 'chase payment'],
  'bank-transfers': ['IBAN', 'wire transfer', 'SEPA'], 'accounting-export': ['DATEV', 'CSV export', 'bookkeeping'],
  'reverse-charge': ['VAT exempt', 'intra-community supply'], 'api-keys': ['token', 'API token'], 'close-account': ['delete account', 'cancel subscription'],
}
const RELATED: Record<string, string[]> = {
  'recurring-invoices': ['create-invoice', 'payment-reminders'], 'create-invoice': ['credit-notes', 'vat-rates'], 'credit-notes': ['create-invoice', 'accounting-export'],
  'payment-reminders': ['recurring-invoices', 'bank-transfers'], 'bank-transfers': ['card-payments', 'payment-reminders'], 'reverse-charge': ['vat-rates', 'create-invoice'],
  webhooks: ['api-keys'], 'api-keys': ['webhooks'], 'close-account': ['accounting-export', 'plans'], 'import-customers': ['create-invoice'],
}

/** The text of every page (Markdown, with links to other pages as `doc:<id>`); screenshots are placed with `[[name]]`. */
const BODIES: Record<string, string> = {
  'get-started': `Ledgerline sends invoices, takes payments and keeps your books ready for your accountant. Most firms are set up in an afternoon.

## Before you start

- Your company's legal name, address and VAT number
- Your bank details: the IBAN and the BIC
- Your customer list, if you keep one in a spreadsheet

## In this section

1. [Create your account](doc:create-account): sign up and add your company details.
2. [Invite your team](doc:invite-team): give colleagues their own login.
3. [Import customers from a spreadsheet](doc:import-customers): bring your customer list in one go.

> [!INFO]
> Every new account starts with a 30-day trial of the Business plan. You do not need a card to start.`,

  'create-account': `## Sign up

1. Go to app.example.com and choose **Start free trial**.
2. Enter your work email and a password of at least 12 characters.
3. Open the confirmation email and choose **Confirm email**. The link works for 24 hours.

## Add your company details

Open **Settings › Company** and fill in:

- **Legal name** and **Address**, exactly as registered. Every invoice prints them.
- **VAT number**. Ledgerline checks it against the EU VIES service and shows a tick when it is valid.
- **Logo**: a PNG or SVG file of at most 2 MB. It appears at the top left of every invoice.

> [!WARNING]
> Change the legal name only when your company is renamed. Invoices already sent keep the old name, as the law requires.

Next, [invite your team](doc:invite-team).`,

  'invite-team': `Each colleague gets their own login, so the history of an invoice shows who sent or changed it.

## Invite a colleague

1. Open **Settings › Team** and choose **Invite**.
2. Enter their email and pick a role.
3. Choose **Send invite**. The invite is valid for 7 days.

## Roles

| Role | What they can do |
| --- | --- |
| Owner | Everything, including the plan and closing the account |
| Admin | Everything except the plan and closing the account |
| Accountant | Read invoices and payments, run exports |
| Sales | Create and send invoices for their own customers |

> [!NOTE]
> Starter includes 2 logins, Business 10 and Enterprise as many as you need. See [Plans and billing](doc:plans).`,

  'import-customers': `Upload a CSV file and Ledgerline creates a customer for each row.

## Prepare the file

- One customer per row, with a header row.
- UTF-8 encoding. In Excel, choose **File › Save as › CSV UTF-8**.
- At most 5,000 rows per file.

\`\`\`text
name,email,vat_number,country,payment_terms
Brightline Architects,accounts@brightline.example.com,DE811234567,DE,14
Cafe Vinter,sara@vinter.example.com,,SE,30
\`\`\`

## Import the file

1. Open **Customers › Import**.
2. Drop the file on the page.
3. Match each column to a Ledgerline field. Columns you do not match are skipped.
4. Choose **Check file**. Ledgerline lists the rows with problems, such as an invalid VAT number or a missing email.
5. Choose **Import**.

> [!TIP]
> A row with the email of an existing customer updates that customer instead of adding a second one.`,

  invoices: `Everything about invoices: one-off and recurring, corrections and reminders.

## In this section

- [Create an invoice](doc:create-invoice)
- [Recurring invoices](doc:recurring-invoices)
- [Credit notes](doc:credit-notes)
- [Payment reminders](doc:payment-reminders)

## Invoice numbers

Ledgerline numbers invoices in one sequence per year, with the year first. Change the format in **Settings › Invoices › Numbering** before you send the first invoice of a year. A number is never used twice, even when the invoice is cancelled with a [credit note](doc:credit-notes).`,

  'create-invoice': `1. Choose **New invoice** at the top of any screen.
2. Pick a customer, or type a new name to create one.
3. Add lines: a description, the quantity, the unit price and the VAT rate. The rate follows the customer's country ([VAT rates](doc:vat-rates)).
4. Check the due date. It follows the customer's payment terms: 14 days unless you set others.
5. Choose **Send**.

## How the customer receives it

- **Email with PDF**: the invoice as a PDF attachment and a link to pay online.
- **Payment link only**: a short email with the link. The customer downloads the PDF from the payment page.
- **Download**: you send the PDF yourself, and Ledgerline marks the invoice as sent.

> [!NOTE]
> A sent invoice cannot be edited. To correct one, issue a [credit note](doc:credit-notes) and send a new invoice.`,

  'recurring-invoices': `A recurring invoice sends a copy of itself on a schedule. Use it for retainers, subscriptions and rent.

## Set up a recurring invoice

1. Open an invoice, sent or draft.
2. Choose **More › Make recurring**.
3. Pick how often it repeats: every week, month, quarter or year.
4. Pick the date of the first copy and choose **Save schedule**.

[[recurring]]

Each copy gets the next invoice number and the customer's current address and VAT rate.

## Stop a recurring invoice

Open it and choose **Stop repeating**. Copies already sent stay as they are. Set an **End date** instead to stop it after the last month of a contract.

> [!WARNING]
> Copies are created at 06:00 in your account's time zone and sent at once. Change the schedule before then to affect the next copy.`,

  'credit-notes': `A credit note cancels an invoice in full or in part. Tax offices expect the original invoice to stay unchanged, so you never delete a sent invoice.

## Cancel an invoice in full

1. Open the invoice and choose **More › Credit note**.
2. Leave every line selected and choose **Create credit note**.
3. Send the credit note to the customer. The invoice shows as **Cancelled**.

## Credit part of an invoice

Unselect the lines you keep, or lower their quantity, before you choose **Create credit note**. The invoice stays open for the rest.

> [!NOTE]
> Credit notes have their own number sequence (CN- followed by the year and a counter). Your accountant sees them in the [accounting export](doc:accounting-export).`,

  'payment-reminders': `Ledgerline reminds customers about unpaid invoices, in your own words, and stops as soon as an invoice is paid.

## Turn reminders on

1. Open **Settings › Payments › Reminders**.
2. Switch on **Send reminders**.
3. Keep the three default steps or change them.

[[reminders]]

## The default steps

| When | Subject | Tone |
| --- | --- | --- |
| 3 days before the due date | Your invoice is due on Friday | Friendly |
| On the due date | Invoice due today | Neutral |
| 7 days after the due date | Overdue invoice | Firm, with the late fee if you charge one |

## Skip one customer

Open the customer and switch off **Payment reminders**. Use it for customers who pay on a fixed day of the month.

> [!TIP]
> Reminders use the placeholders {invoice_number}, {amount_due} and {due_date}. A preview shows the email with your latest invoice.`,

  payments: `Ledgerline matches every payment to its invoice, so you see at a glance what is paid, due and overdue.

## In this section

- [Card payments](doc:card-payments): customers pay from the link in the invoice email.
- [Bank transfers](doc:bank-transfers): your bank details and a payment reference on every invoice.

The export for your accountant is under Integrations: [Accounting export](doc:accounting-export).`,

  'card-payments': `With card payments on, every invoice email has a **Pay now** button. The customer pays on a page with your logo, and the invoice is marked as paid at once.

## Turn card payments on

1. Open **Settings › Payments › Cards** and choose **Connect payment provider**.
2. Sign in to the provider, or create an account there, and confirm.
3. Back in Ledgerline, choose the cards you accept.

## Fees

The provider's fee is taken from each payment. Ledgerline adds no fee of its own. The [accounting export](doc:accounting-export) lists the fee of each payment in its own column.

> [!NOTE]
> Payouts reach your bank account two working days after the payment.`,

  'bank-transfers': `Every invoice shows your bank details and a payment reference. When your bank feed is connected, Ledgerline matches incoming transfers by that reference.

## Add your bank details

1. Open **Settings › Payments › Bank details**.
2. Enter the account holder, the IBAN and the BIC.
3. Pick the payment reference: the invoice number (recommended) or the customer number.
4. Choose **Save**.

[[bank]]

## Match transfers

With a bank feed, Ledgerline matches a transfer whose reference and amount fit an open invoice. Transfers that do not fit wait under **Payments › To match**: pick the invoice, or split the transfer over several invoices.

> [!WARNING]
> A new IBAN applies to invoices you send from now on. Invoices already sent keep the old details, so keep the old account open until they are paid.`,

  'accounting-export': `Export invoices, credit notes and payments for your accountant, for a month, a quarter or a year.

## Export

1. Open **Reports › Accounting export**.
2. Pick the period and the format: CSV or DATEV.
3. Choose **Export**. The file downloads at once; large periods arrive by email.

## The columns of the CSV file

| Column | What it holds |
| --- | --- |
| document_number | The invoice or credit note number |
| document_date | The date of issue |
| customer_vat_number | Empty for private customers |
| net_amount | The amount without VAT |
| vat_rate | The rate, such as 19.00 |
| vat_amount | The VAT of the document |
| paid_on | The date of the last payment, empty while open |

> [!INFO]
> The DATEV format uses your chart of accounts. Set the revenue accounts in **Settings › Invoices › Accounts** first.`,

  taxes: `Ledgerline prints the right VAT on each invoice from the product's rate and the customer's country.

## In this section

- [VAT rates](doc:vat-rates): standard and reduced rates, per product and per country.
- [Reverse charge](doc:reverse-charge): business customers in other EU countries.

> [!NOTE]
> Ledgerline does not file tax returns. The [accounting export](doc:accounting-export) gives your accountant what the return needs.`,

  'vat-rates': `Each product has a rate type: standard, reduced or zero. Ledgerline turns the type into the rate of the country the invoice is taxed in.

## Rates of your home country

| Rate type | Germany | Austria | Sweden |
| --- | --- | --- | --- |
| Standard | 19 % | 20 % | 25 % |
| Reduced | 7 % | 10 % | 12 % |
| Zero | 0 % | 0 % | 0 % |

## Change the rate of a product

Open **Products**, pick the product and change **Rate type**. Invoices already sent keep their rate.

> [!WARNING]
> When a government changes a rate, Ledgerline updates the table on the day it takes effect. Check your recurring invoices on that day.`,

  'reverse-charge': `When you sell to a business in another EU country, the customer pays the VAT in their own country. Your invoice shows no VAT and a note that says so.

## When Ledgerline applies it

All three must be true:

- The customer is in another EU country.
- The customer has a VAT number that VIES confirms.
- The product is a service or goods that leave your country.

## The note on the invoice

Ledgerline prints "Reverse charge" and the article of the VAT directive under the total. Change the wording in **Settings › Invoices › Notes**.

> [!WARNING]
> If VIES cannot confirm the VAT number on the day you send, Ledgerline charges VAT. Send a [credit note](doc:credit-notes) and a new invoice once the number is confirmed.`,

  integrations: `Connect Ledgerline to the tools you already use.

## In this section

- [Accounting export](doc:accounting-export): files for your accountant.
- [Webhooks](doc:webhooks): a request to your server when something happens.
- [API keys](doc:api-keys): access for your own scripts and integrations.

Shop and bank connections are under **Settings › Connections**. Each one lists what it reads and writes before you connect it.`,

  webhooks: `A webhook sends a POST request to your server when an invoice changes. Use it to update your own systems without polling the API.

## Add a webhook

1. Open **Settings › Developers › Webhooks** and choose **Add endpoint**.
2. Enter the URL. It must use HTTPS.
3. Pick the events: invoice.paid, invoice.overdue, invoice.cancelled.
4. Choose **Save**. Ledgerline shows the signing secret once; store it on your server.

## The request

\`\`\`json
{
  "event": "invoice.paid",
  "invoice": { "id": "inv_8f2k1", "number": "0142", "amount_due": 0, "currency": "EUR" },
  "payment": { "method": "card", "amount": 1190.00, "fee": 17.25 }
}
\`\`\`

Every request has a **Ledgerline-Signature** header: an HMAC-SHA256 of the body with your signing secret. Reject requests whose signature does not match.

> [!NOTE]
> Ledgerline retries a failed delivery 6 times over 24 hours, then switches the endpoint off and emails the account owner.`,

  'api-keys': `An API key lets a script or an integration use the Ledgerline API in your account's name.

## Create a key

1. Open **Settings › Developers › API keys** and choose **New key**.
2. Name it after what uses it, such as "Shop sync".
3. Pick **Read only** or **Read and write**.
4. Copy the key. Ledgerline shows it once.

\`\`\`bash
curl https://api.example.com/v4/invoices?status=open \\
  -H "Authorization: Bearer $LEDGERLINE_API_KEY"
\`\`\`

## Revoke a key

Choose **Revoke** next to the key. Requests with it fail at once. The list shows when each key was last used, so you find the ones nobody needs.

> [!WARNING]
> Never put a key in code that runs in a browser or an app. Anyone can read it there.`,

  account: `Your Ledgerline plan, the invoices Ledgerline sends you and how to leave.

## In this section

- [Plans and billing](doc:plans)
- [Close your account](doc:close-account)

Only the account owner sees these settings. To make someone else the owner, open **Settings › Team**, pick the person and choose **Make owner**.`,

  plans: `Every plan sends unlimited invoices. The plans differ in logins and automation.

| | Starter | Business | Enterprise |
| --- | --- | --- | --- |
| Logins | 2 | 10 | Unlimited |
| Recurring invoices | No | Yes | Yes |
| Payment reminders | No | Yes | Yes |
| API and webhooks | No | Yes | Yes |
| Price per month | 12 € | 39 € | On request |

## Change your plan

Open **Settings › Plan** and choose **Change plan**. An upgrade applies at once and you pay the difference for the rest of the month. A downgrade applies from your next billing date.`,

  'close-account': `Closing the account deletes your invoices, customers and payments. Export what you need to keep first.

## Before you close

1. Run an [accounting export](doc:accounting-export) for every year you must keep records of.
2. Download the PDF archive in **Settings › Data › Download all invoices**.
3. Stop your [recurring invoices](doc:recurring-invoices) and revoke your [API keys](doc:api-keys).

## Close the account

Open **Settings › Plan**, choose **Close account** and type your company name to confirm. The subscription ends at once; you are not charged again.

> [!WARNING]
> Invoices stay downloadable for 30 days after closing. After that they are deleted and cannot be restored.`,
}

/** The section the next version adds to "Recurring invoices": the answer to a reader's feedback (Kenji's draft). */
const CHANGE_AMOUNT = `## Change the amount from the next copy

1. Open the recurring invoice and choose **Edit schedule**.
2. Change the lines: the price, the quantity or the VAT rate.
3. Choose **Apply from next copy**.

Copies already sent keep the old amount. To change the price from a later date, set **Apply from** to the date of the first copy with the new price.`

/** A page's body: its Markdown, with each `[[picture]]` line as a screenshot block. */
function body(id: string, pic: Record<string, ImageValue>, extra?: string): unknown[] | undefined {
  const md = BODIES[id]
  if (!md) return undefined
  const out: unknown[] = []
  for (const part of md.split(/\n\n\[\[(\w+)\]\]\n\n/)) {
    if (pic[part]) out.push({ ...pic[part], _type: 'screenshot', _key: `shot-${part}`, caption: (PICTURES as Record<string, { title: string }>)[part].title })
    else out.push(part)
  }
  if (extra) out.push(extra)
  return out
}

const slug = (current: string) => ({ _type: 'slug', current })

/** The page's URL after the reorganisation (the paths readers send feedback from). */
function urlOf(id: string): string {
  const row = PAGES.find((p) => p[0] === id)!
  const own = id === 'account' ? 'billing' : row[3]
  const parent = id === 'accounting-export' ? 'integrations' : row[2]
  return parent ? `${urlOf(parent)}/${own}` : `/${own}`
}

/** Answers to "Was this page helpful?", sent from the docs website, then triaged by the page owners. */
const FEEDBACK: { page: string; helpful: 'Yes' | 'No'; comment?: string; hoursAgo: number; status?: string; assignee?: PersonKey; followUp?: number; note?: string }[] = [
  { page: 'recurring-invoices', helpful: 'No', comment: 'How do I change the amount from next month without starting a new recurring invoice?', hoursAgo: 30,
    status: 'in_progress', assignee: 'kenji', followUp: 2, note: 'Third question about this in a month. Writing a section on Edit schedule, draft is in the page.' },
  { page: 'reverse-charge', helpful: 'No', comment: 'Which note exactly has to be on the invoice? An example would help.', hoursAgo: 9 },
  { page: 'import-customers', helpful: 'Yes', comment: 'The column matching worked first time. Thanks.', hoursAgo: 52, status: 'no_action' },
  { page: 'bank-transfers', helpful: 'No', comment: 'The screenshot shows the old settings screen.', hoursAgo: 20, status: 'in_progress', assignee: 'kenji', followUp: 4,
    note: 'Bank details moved under Settings › Payments in 4.2. New screenshot after the 4.3 design freeze.' },
  { page: 'create-invoice', helpful: 'Yes', hoursAgo: 4 },
  { page: 'webhooks', helpful: 'Yes', comment: 'Clear. Please add an example of the paid event body.', hoursAgo: 140, status: 'resolved', assignee: 'priya', note: 'Added the invoice.paid example.' },
  { page: 'card-payments', helpful: 'No', comment: 'Does this work for customers outside the EU?', hoursAgo: 6 },
  { page: 'payment-reminders', helpful: 'Yes', comment: 'Can the reminders go out in German for German customers?', hoursAgo: 75, status: 'in_progress', assignee: 'priya', followUp: 7,
    note: 'Yes, from the customer language. Add a sentence and a link to the translations page.' },
  { page: 'api-keys', helpful: 'No', comment: 'What can a read-only key do? Can it download PDFs?', hoursAgo: 2 },
]

// ------------------------------------------------------------------ the project
export const docs: UseCase = {
  key: 'docs', case: 'docs', name: 'Product docs',
  summary: 'Ledgerline, an invented invoicing app, and its help centre: 22 docs pages in a tree with nested URLs, owners and review dates, release notes, a "Was this page helpful?" form linked to each page, redirects kept when pages moved, and the next version waiting in a scheduled release.',
  private: false,
  modules: ['forms', 'workspace.comments', 'ai', 'workspace.discussions', 'workspace.notes'],
  pins: ['seo/seo', 'query'],
  members: { priya: 'admin', lena: 'editor', kenji: 'editor', sam: 'developer', rahul: 'contributor', ines: 'viewer' },
  settings: {
    timeZone: 'Europe/Berlin',
    sites: [{ id: 'main', name: SITE, url: SITE_URL }],
    i18n: {
      languages: [{ id: 'en', tag: 'en-GB', title: 'English', nativeName: 'English', enabled: true }],
      defaultLanguage: 'en',
      routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
      permalinks: { docPage: { pattern: '/{path}', parentField: 'parent' }, releaseNote: { pattern: '/release-notes/{slug}' } },
    },
    // Automatic redirects: a published page that moves keeps its old URL as a managed redirect.
    redirects: { auto: true, autoStatus: 308 },
  },
  async seed(k) {
    k.schema(DOCS_SCHEMA)
    k.formSettings('pageFeedback', { retentionDays: 365, rateLimit: { perMinute: 60, perHour: 600 },
      statuses: [{ value: 'new', title: { en: 'New' }, color: 'blue' }, { value: 'in_progress', title: { en: 'Page being fixed' }, color: 'amber' },
        { value: 'resolved', title: { en: 'Page updated' }, color: 'green' }, { value: 'no_action', title: { en: 'No action needed' }, color: 'gray' }] })
    const pic = await k.pictures(PICTURES)
    const owner = (p: PersonKey) => ({ _type: 'userRef', id: k.user(p).id })

    // The pages: the sections first (Priya set up the structure), then each writer's own pages, in tree order.
    const order = new Map<string, number>()
    for (const [id, , parent] of PAGES) order.set(id, (PAGES.filter((p) => p[2] === parent).findIndex((p) => p[0] === id) + 1) * 10)
    const page = ([id, title, parent, s, summary, since, pageType, who, reviewed, reviewBy]: PageRow): Doc => ({
      _id: id, _type: 'docPage', title, slug: slug(s), summary, since, pageType, plans: PLANS[id] ?? ['Starter', 'Business', 'Enterprise'],
      ...(parent ? { parent: { _type: 'reference', _ref: parent } } : {}), order: order.get(id),
      ...(body(id, pic) ? { body: body(id, pic) } : {}),
      ...(SEARCH_TERMS[id] ? { searchTerms: SEARCH_TERMS[id] } : {}),
      owner: owner(who), lastReviewed: k.day(reviewed), reviewBy: k.day(reviewBy),
    })
    const sections = PAGES.filter((p) => !p[2])
    k.publish(sections.map(page), 'priya')
    for (const who of ['priya', 'kenji', 'lena'] as const) k.publish(PAGES.filter((p) => p[2] && p[7] === who).map(page), who)
    // Related pages once every page exists.
    k.actions(Object.entries(RELATED).flatMap(([id, rel]) => [
      { actionType: 'edit' as const, id, patch: { set: { related: rel.map((r) => k.ref(r)) } } },
      { actionType: 'publish' as const, id },
    ]), 'priya')

    k.publish([{ _id: 'docsSettings', _type: 'docsSettings', siteName: SITE, announcement: 'Ledgerline 4.2 adds payment reminders.',
      announcementLink: { _type: 'reference', _ref: 'payment-reminders' }, supportEmail: 'support@example.com', statusPage: 'https://status.example.com' }], 'priya')
    k.publish([
      { _id: 'release-4-0', _type: 'releaseNote', version: '4.0', slug: slug('4-0'), releasedOn: k.day(-420),
        summary: 'A new invoice editor, card payments from the payment link and VAT per customer country.',
        body: 'Ledgerline 4.0 rebuilds the invoice editor and adds card payments.\n\n- The [invoice editor](doc:create-invoice) checks the VAT rate of each line against the customer\'s country.\n- Customers pay by card from the link in the invoice email ([Card payments](doc:card-payments)).\n- [VAT rates](doc:vat-rates) cover Germany, Austria and Sweden.',
        pages: ['create-invoice', 'card-payments', 'vat-rates', 'reverse-charge'].map((r) => k.ref(r)) },
      { _id: 'release-4-1', _type: 'releaseNote', version: '4.1', slug: slug('4-1'), releasedOn: k.day(-160),
        summary: 'Recurring invoices, customer import from CSV, webhooks and the DATEV export.',
        body: 'Ledgerline 4.1 is about work you do every month.\n\n- [Recurring invoices](doc:recurring-invoices) send themselves on a schedule.\n- [Import customers](doc:import-customers) from a CSV file.\n- [Webhooks](doc:webhooks) tell your server when an invoice is paid.\n- The [accounting export](doc:accounting-export) writes DATEV files.',
        pages: ['recurring-invoices', 'import-customers', 'webhooks', 'accounting-export'].map((r) => k.ref(r)) },
      { _id: 'release-4-2', _type: 'releaseNote', version: '4.2', slug: slug('4-2'), releasedOn: k.day(-6),
        summary: 'Payment reminders before and after the due date.',
        body: 'Ledgerline 4.2 reminds customers about unpaid invoices, in your own words.\n\n- Three [payment reminders](doc:payment-reminders) by default: before, on and after the due date.\n- Bank details moved to **Settings › Payments** ([Bank transfers](doc:bank-transfers)).\n\n> [!NOTE]\n> Reminders are off for existing accounts until you switch them on.',
        pages: ['payment-reminders', 'bank-transfers'].map((r) => k.ref(r)) },
    ], 'priya')

    // The team reorganises the docs. Lena moves "Accounting export" from Payments to Integrations, and Priya gives the
    // section "Account and billing" the slug "billing". Their old URLs (and those of the two pages under the section)
    // become automatic redirects (Settings › Languages & URLs › Redirects).
    treeService(k.app).move(k.as('lena'), { id: 'accounting-export', parent: 'integrations', index: 0 })
    k.actions([{ actionType: 'edit', id: 'account', patch: { set: { slug: slug('billing') } } }, { actionType: 'publish', id: 'account' }], 'priya')
    // Redirects from the old help centre, kept by hand.
    const project = k.app.project(k.project.id)
    for (const [from, to, status, match, note] of [
      ['/help/getting-started', '/get-started', 301, 'exact', 'Old help centre'],
      ['^/help/articles/(\\d+)-(?<slug>[a-z0-9-]+)$', '/$<slug>', 301, 'regex', 'Old help centre article URLs'],
      ['/invoicing/recurring', '/invoices/recurring-invoices', 308, 'exact', 'Link in the 4.1 newsletter'],
    ] as const) k.app.redirects.create(project, k.ctx.ds, { from, to, status, match, note })

    // The next version's docs wait in a scheduled release: a new page, two edited pages and the release note.
    const rel = releases(k.app)
    const ctx = k.as('priya')
    const launch = rel.create(ctx, { title: 'Ledgerline 4.3 docs', description: 'Partial payments and the new export columns. Publishes with the 4.3 rollout.' })
    rel.putVersion(ctx, launch.id, 'partial-payments', { type: 'docPage', document: { title: 'Partial payments', slug: slug('partial-payments'), parent: { _type: 'reference', _ref: 'payments' }, order: 30,
      summary: 'Record a part payment and keep the rest of the invoice open.', since: '4.3', pageType: 'how-to', plans: ['Business', 'Enterprise'], owner: owner('kenji'),
      lastReviewed: k.day(0), reviewBy: k.day(180), searchTerms: ['instalment', 'part payment', 'deposit'],
      body: 'Customers sometimes pay an invoice in parts: a deposit first, the rest on delivery. Ledgerline keeps the invoice open until the full amount is in.\n\n## Record a part payment\n\n1. Open the invoice and choose **Record payment**.\n2. Enter the amount received and the date.\n3. Choose **Save**. The invoice shows **Partly paid** and the amount still due.\n\n[Payment reminders](doc:payment-reminders) ask only for the amount still due.\n\n> [!NOTE]\n> Card payments from the payment link can also be partial when you switch on **Allow partial payments** in **Settings › Payments › Cards**.',
      related: [k.ref('card-payments'), k.ref('payment-reminders')] } })
    rel.putVersion(ctx, launch.id, 'payments', { patch: { set: { body: BODIES.payments.replace('every invoice.\n', 'every invoice.\n- [Partial payments](doc:partial-payments): record part of an amount and keep the rest open.\n') } } })
    rel.putVersion(ctx, launch.id, 'accounting-export', { patch: { set: { lastReviewed: k.day(0), reviewBy: k.day(180),
      body: `${BODIES['accounting-export'].replace('| paid_on |', '| amount_paid | The amount received so far |\n| paid_on |')}\n\n## New in 4.3\n\nThe column amount_paid shows part payments ([Partial payments](doc:partial-payments)).` } } })
    rel.putVersion(ctx, launch.id, 'card-payments', { patch: { set: { body: `${BODIES['card-payments']}\n\n## Part payments by card\n\nSwitch on **Allow partial payments** to let customers pay part of an invoice by card ([Partial payments](doc:partial-payments)).` } } })
    rel.putVersion(ctx, launch.id, 'release-4-3', { type: 'releaseNote', document: { version: '4.3', slug: slug('4-3'), releasedOn: k.day(12),
      summary: 'Partial payments, and the amount paid in the accounting export.',
      body: 'Ledgerline 4.3 handles invoices paid in parts.\n\n- Record [partial payments](doc:partial-payments) by bank transfer or by card.\n- The [accounting export](doc:accounting-export) has a new column, amount_paid.',
      pages: ['partial-payments', 'accounting-export', 'card-payments'].map((r) => k.ref(r)) } })
    rel.update(ctx, launch.id, { summary: 'Adds the page Partial payments under Payments and the release note 4.3, links the new page from Payments, and updates Accounting export (the new column amount_paid) and Card payments (part payments by card). Nothing is taken offline.' })
    rel.schedule(ctx, launch.id, { publishAt: k.at(12, 7), timezone: 'Europe/Berlin' })

    // Work in progress: Kenji's answer to a reader's feedback (a newer draft of a published page), a page Lena is
    // writing, and a troubleshooting page from support (Rahul is a contributor: he writes drafts, editors publish).
    k.actions([{ actionType: 'edit', id: 'recurring-invoices', patch: { set: { body: body('recurring-invoices', pic, CHANGE_AMOUNT) } } }], 'kenji')
    k.draft([{ _id: 'invoice-currencies', _type: 'docPage', title: 'Invoices in other currencies', slug: slug('invoice-currencies'), parent: { _type: 'reference', _ref: 'invoices' }, order: 50,
      summary: 'Invoice a customer in their own currency; Ledgerline converts the amounts for your books.', since: '4.2', pageType: 'how-to', plans: ['Business', 'Enterprise'],
      owner: owner('lena'), reviewBy: k.day(180), searchTerms: ['foreign currency', 'exchange rate', 'USD', 'GBP'],
      body: 'Set a currency on the customer, and every invoice to them is in that currency.\n\n## Set the currency\n\n1. Open the customer and choose **Edit**.\n2. Pick the **Invoice currency**.\n\n## Exchange rates\n\nLedgerline converts each invoice at the European Central Bank rate of its date of issue. The [accounting export](doc:accounting-export) lists both amounts.\n\n> [!WARNING]\n> TODO: check with Priya whether payment reminders show the converted amount.' }], 'lena')
    k.draft([{ _id: 'email-delivery', _type: 'docPage', title: 'Invoice emails that do not arrive', slug: slug('invoice-emails-not-arriving'), parent: { _type: 'reference', _ref: 'invoices' }, order: 60,
      summary: 'What to check when a customer says they never received an invoice.', since: '4.0', pageType: 'troubleshooting', plans: ['Starter', 'Business', 'Enterprise'],
      searchTerms: ['spam', 'email not received', 'bounce'],
      body: 'Most missing invoices are in the customer\'s spam folder or were sent to an old address.\n\n## Check the delivery\n\n1. Open the invoice and choose **History**.\n2. Look for **Delivered**, **Opened** or **Bounced** next to the email.\n\n## If it bounced\n\nCorrect the customer\'s email and choose **Send again**. The invoice keeps its number.\n\n## If it was delivered\n\nAsk the customer to check their spam folder and to add billing@example.com to their contacts. Or send the [payment link only](doc:create-invoice).' }], 'rahul')

    await k.submissions('pageFeedback', FEEDBACK.map((f) => ({ fields: { page: f.page, helpful: f.helpful, ...(f.comment ? { comment: f.comment } : {}) }, page: urlOf(f.page), formTitle: 'Was this page helpful?',
      hoursAgo: f.hoursAgo, ...(f.status ? { status: f.status } : {}), ...(f.assignee ? { assignee: f.assignee } : {}), ...(f.followUp !== undefined ? { followUp: f.followUp } : {}), ...(f.note ? { note: f.note } : {}) })))

    k.structure({ title: 'Content', items: [
      { kind: 'document', type: 'docsSettings', title: 'Docs settings', icon: 'settings' },
      { kind: 'type', type: 'docPage', title: 'Docs pages', icon: 'book-open' },
      { kind: 'list', id: 'review-due', title: 'Review due', icon: 'calendar-clock', types: ['docPage'], filter: '_type == "docPage" && reviewBy < now()', ordering: [{ field: 'reviewBy', direction: 'asc' }],
        description: 'Pages past their review date, oldest first.' },
      { kind: 'divider', title: 'Changelog' },
      { kind: 'type', type: 'releaseNote', title: 'Release notes', icon: 'megaphone', ordering: [{ field: 'releasedOn', direction: 'desc' }] },
      { kind: 'divider' },
      { kind: 'link', title: 'Docs website', url: SITE_URL, icon: 'globe' },
    ] })
    k.views({
      'review-due': { type: 'docPage', name: 'Review due', kind: 'table', columns: ['owner', 'lastReviewed', 'reviewBy', 'since'],
        filter: [{ field: 'reviewBy', op: '<', value: '@today' }], sort: [{ field: 'reviewBy', dir: 'asc' }], position: 0 },
      'all-pages': { type: 'docPage', name: 'All pages', kind: 'table', columns: ['owner', 'since', 'pageType', 'reviewBy', '_updatedAt'], position: 1 },
      'pages-by-version': { type: 'docPage', name: 'By version', kind: 'chart', chart: { by: 'since' }, position: 2 },
      'pages-by-type': { type: 'docPage', name: 'By page type', kind: 'board', groupBy: 'pageType', columns: ['owner', 'since', 'reviewBy'], position: 3 },
      'release-history': { type: 'releaseNote', name: 'History', kind: 'table', columns: ['releasedOn', 'summary'], sort: [{ field: 'releasedOn', dir: 'desc' }] },
    }, {
      docPage: { description: 'The Ledgerline docs as a page tree. A page\'s URL is its path in the tree. Review due lists the pages past their review date.' },
      releaseNote: { description: 'One note per Ledgerline version, with the docs pages that changed.' },
    })
    const w = (key: string, widget: string, width: number, title?: string, settings?: Record<string, unknown>) => ({ key, widget, width, ...(title ? { title } : {}), ...(settings ? { settings } : {}) })
    k.dashboard({
      intro: {
        eyebrow: 'Ledgerline', title: 'Product docs and help centre', layout: 'image-right', image: pic.recurring.asset._ref,
        body: 'Ledgerline is an invoicing app, and these are its docs: a page tree whose path is the URL, an owner and a review date on every page, release notes, and a "Was this page helpful?" form linked to each page.\n\nOpen a page to see the writing canvas with its review panel, then **Review due** for the pages past their date. The docs team talks in **Discussions** and keeps its routines in **Notes**.',
        ctas: [{ label: 'Open a docs page', url: 'content/docPage/recurring-invoices' }, { label: 'Reader feedback', url: 'submissions' }],
      },
      sections: [
        { key: 'docs-team', title: 'Docs team', widgets: [
          w('overdue', 'query', 3, 'Reviews overdue', { view: 'review-due', display: 'number' }),
          w('versions', 'query', 5, 'Pages per version', { view: 'pages-by-version', display: 'chart' }),
          w('feedback', 'submissions', 4),
          w('review', 'view', 12, 'Review due', { view: 'review-due' }),
        ] },
        { key: 'today', title: 'Today', widgets: [
          w('tasks', 'tasks', 6),
          w('recent', 'recently-edited', 6, undefined, { limit: 6 }),
          w('upcoming', 'upcoming', 6),
          w('comments', 'comments-for-you', 6),
        ] },
      ],
    })

    k.comment('recurring-invoices', [
      { by: 'kenji', body: 'Added "Change the amount from the next copy" after this week\'s feedback. @admin can you check the steps against 4.2 before I publish? I will set the new review date then.', field: 'body' },
      { by: 'priya', body: 'The button is Apply from next copy in 4.2, so the steps match. Link it from Payment reminders too.' },
    ])
    k.comment('reverse-charge', [
      { by: 'lena', body: 'Two readers asked for the exact wording of the note. I asked our tax adviser for the text per country. @priya this page is four months past its review date.', field: 'body' },
      { by: 'priya', body: 'Thanks. Put the wording in a table, one row per country, and set the review for three months.' },
    ])
    k.askReview('lena', { id: 'invoice-currencies', type: 'docPage', title: 'Invoices in other currencies' }, 'A first draft for the multi-currency page. One open question about reminders is marked in the text.')
    k.instruction({ slug: 'docs-style', title: 'Docs style guide', description: 'How Ledgerline docs pages are written.',
      body: 'Write for a bookkeeper using Ledgerline for the first time. Address the reader as "you". One task per page; steps are a numbered list that starts with a verb. Name buttons and menus exactly as the app shows them, in bold, with › between menu levels (**Settings › Payments**). Summaries are one or two sentences and say what the reader can do. Link other pages with document links, never with URLs. Never promise dates for features that are not released.' })

    // The docs team's talk and notes: the 4.3 freeze, a troubleshooting page from support, new screenshots.
    k.discussions({
      categories: [
        { key: 'writing', name: 'Writing the docs', description: 'Pages, the tree and the style guide.', color: 'blue' },
        { key: 'support', name: 'From support', description: 'What customers ask, and pages that need fixing.', color: 'amber' },
      ],
      threads: [
        { by: 'rahul', title: 'Customers keep finding invoices in spam', category: 'support', days: -6,
          body: 'Five tickets this week about invoice emails that never arrived. I drafted "Invoice emails that do not arrive" under Invoices. @priya is a troubleshooting page the right place?',
          replies: [['priya', 'Yes. Keep it to the checks a customer can do themselves, and link it from Create an invoice once it is published.', -5], ['rahul', 'Thanks, I will add the link in the draft.', -5]], answer: 0 },
        { by: 'priya', title: 'Docs freeze for 4.3', category: 'writing', days: -3, pinned: true, react: ['lena', '👍'],
          body: 'The 4.3 pages wait in the scheduled release "Ledgerline 4.3 docs". Until it publishes, please do not edit Payments, Card payments or Accounting export outside the release. @kenji @lena',
          replies: [['lena', 'Noted. My currency page is a separate draft and does not touch them.', -3], ['kenji', 'Same for the change to Recurring invoices.', -2]] },
        { by: 'lena', title: 'New screenshots after the 4.3 design freeze?', category: 'writing', days: -1,
          body: 'The settings screens change in 4.3. Shall we wait with new screenshots until the design freeze? @sam',
          replies: [['sam', 'Yes, the freeze is next week. I will send the new screens then.', -1]] },
      ],
    })
    k.notes({
      notebook: { id: 'notebook-docs', title: 'Docs team', icon: '📚', description: 'Routines and plans of the Ledgerline docs team.', by: 'priya' },
      notes: [
        { id: 'note-review-routine', by: 'priya', title: 'Monthly review routine', icon: '🗓️', days: -10, pinned: true, links: ['reverse-charge'],
          body: '1. Open **Review due** on the first Monday of the month.\n2. Each owner checks their pages against the current version.\n3. Set Last reviewed to today and Review by six months out.\n4. Pages with "No" answers in Page feedback come first.\n\nMost overdue now: Reverse charge.' },
        { id: 'note-docs-questions', by: 'admin', visibility: 'personal', title: 'Questions for the next docs sync', icon: '📝', days: -2,
          body: '- Do we translate the docs into German this year?\n- Should every release note link the pages it changed?\n- A glossary page for tax terms' },
      ],
    })
  },
}
