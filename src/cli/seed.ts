// Demo content: a company website and its blog, built with a page builder (examples/next-site is its website).
// WS-C: two sites (main + blog) share the content, in English and German (posts use document-level i18n, pages
// field-level).
import { SepareError } from '../lib/errors.ts'
import { say, success, printReport, type ReportSection } from '../../sdk/cli/tty.ts' // TES-811: the summary wrapped to the terminal
import { emailService } from '../email/service.ts'
import { stmt } from '../store/sqlite/db.ts'
import { POLICY_TYPE, seedPolicies, withoutTypeLocks } from './seed/policies.ts' // TES-684
import { PRESS_RELEASE_TYPE, seedPressReleases } from './seed/press.ts' // TES-559
import { PROJECT_TYPE, seedProjects } from './seed/projects.ts' // TES-858: public and private fields in one type
import { seedMenus } from './seed/menus.ts' // TES-727
import { LAYOUT_BLOCKS, LAYOUT_GUIDE_BODY, LAYOUT_GUIDE_PAGE } from './seed/layout-blocks.ts' // TES-723
import { DEMO_CARD_OPTIONS, DEMO_OG_TEMPLATE } from './seed-og.ts' // 0.44 (TES-414)
import type { App } from '../server/context.ts'
import type { FieldDef, MemberDef, SchemaDefinition } from '../schema/types.ts'
import { renderPreview } from './seed-previews.ts'
import { resolveAccess } from '../auth/permissions.ts'
import type { Ctx } from '../content/service.ts'
import type { Action } from '../content/types.ts'
import { saveFormSettings } from '../forms/settings.ts' // 0.17
import type { Structure } from '../structure/types.ts'
import { structureService } from '../structure/service.ts'
import { writeDemoAnalytics } from '../analytics/demo.ts' // WS-N
import type { DemoMediaFile } from '../analytics/demo-media.ts' // TES-983
import { mediaLibrary, parseListQuery } from '../media/library.ts'
import { fileVisibility } from '../media/visibility.ts'
import { kindOf } from '../media/kinds.ts'
import { contentSnapshot } from '../analytics/explore.ts' // 0.32: usage history
import { generateDemoActivity } from '../activity/demo.ts' // 0.34 (TES-365)
import { seedOrganizationSignIns, seedSecurityLog } from './seed/security.ts' // TES-767
import { seedAllowedAddresses } from './seed/allowed-addresses.ts' // TES-993
import { seedSingleSignOn } from './seed/single-sign-on.ts' // TES-582
import { seedTwoFactorPolicy } from './seed/two-factor.ts' // TES-835
import { seedClientDetails } from '../client-details/record.ts' // TES-700
import { instanceClientDetails, setInstanceClientDetails } from '../client-details/settings.ts' // TES-888
import { magicLinkEnabled, setSignInMethods } from '../auth/sign-in-methods.ts' // TES-888
import { setServeProbe } from '../setup/reach-check.ts' // TES-888
import { MODULES, moduleEnabled, moduleStates, onlyModules, setInstanceModules, type ModuleName } from '../modules.ts' // 0.17 (WS-C)
import { defaultAiSettings } from '../ai/settings.ts' // 0.37 (TES-372)
import { builtinAgent, listAgents, setBuiltin } from '../ai/agents.ts' // TES-551
import { createAgent } from '../ai/custom-agents.ts' // TES-551 (M2): the demo's custom agent
import { checkGoal, createGoal } from '../ai/goals/service.ts' // TES-773: the demo agent's standing goal
import { GoalStore } from '../ai/goals/store.ts'
import { installRecipe } from '../ai/recipes.ts' // TES-551 (M6)
import { RunStore } from '../ai/runtime/store.ts' // TES-551 (M6): the demo's delegation tree
import { recordAiUsage } from '../ai/log.ts' // TES-772: the demo run's model calls in the AI log
import { proposalStore } from '../ai/proposals.ts' // TES-771: the review inbox's proposals
import { agentCredential } from '../ai/custom-agents.ts' // TES-771
import { setTokenAgent } from '../ai/agent-link.ts' // TES-551 (M3): a token that acts as it
import { proposeInstruction } from '../ai/memory.ts' // TES-551 (M4): a proposed instruction waiting for review
import { evalStore } from '../ai/evals/store.ts' // TES-551 (M5): an eval case of the custom agent
import { instructionStore, saveInstruction, scopeIdOf, type InstructionScope } from '../ai/instructions/service.ts' // TES-551
import { setPersonas, storedPersonas } from '../ai/personas.ts' // TES-777
import type { Principal } from '../auth/permissions.ts'
import type { ApiToken, Permission, User } from '../store/types.ts'
import { DEMO_PREVIEW_SECRET, EXAMPLE_ORIGIN, exampleCommand, websiteTokens } from '../../sdk/cli/demo-website.ts' // TES-780: the demo's website (separe demo website)
import { seedShowcase } from './seed/showcase.ts' // TES-431: the Demo site as the showcase
import { seedCorrections, demoCorrections } from './seed/corrections.ts' // TES-567
import { DEMO_TEAM, DEMO_INVITES, DEMO_ACME_PEOPLE, DEMO_CLIENT_EDITOR, DEMO_LIMITED, seedLimitedPeople, seedAcmePeople, seedDemoOrganizationRoles, seedClientEditor, demoPasswordHash, demoPeopleWithoutLogin } from './seed/people.ts' // TES-492; feat/org-roles: the Client editor
import { seedComments } from './seed/comments.ts' // feat/comment-attachments
import { seedNotes } from './seed/notes.ts' // TES-586
import { seedDiscussions } from './seed/discussions.ts' // TES-585
import { seedInbox } from './seed/inbox.ts' // TES-771
import { DEMO_SITE_PINS, seedPins } from './seed/pins.ts' // TES-779
import { seedAgentWork } from './seed/agent-work.ts' // TES-772, TES-773
import { seedPreviewLinks } from './seed/preview-links.ts' // TES-561
import { seedRestricted, seedLocked } from './seed/restricted.ts' // TES-556, TES-852
import { seedLeaving } from './seed/leaving.ts' // TES-981, TES-985
import { seedMessageLog } from './seed/message-log.ts' // TES-941
import { seedNotifications } from './seed/notifications.ts' // TES-842
import { seedAutomationRecipes } from './seed/automation-recipes.ts' // TES-857
import { seedDigests } from './seed/digests.ts' // TES-819
import { seedChat } from './seed/chat.ts' // TES-833
import { POLICY_PRESETS } from '../mcp/policy.ts' // TES-856: the demo's Ops assistant asks before admin changes
import { seedAiHistory } from './seed/ai-history.ts' // TES-828: the AI area's history (calls, runs, a conversation; the Researcher on)
import { seedHandbook } from './seed/handbook.ts' // 0.54 (TES-443): the Notion-style editorial handbook
import { seedDemoViews } from './seed/views.ts' // C14, TES-522: the posts' table, gallery and list views
import { seedDemoBrand } from './seed/brand.ts' // TES-830
import { seedDemoDashboard, seedDemoOrgDashboard } from './seed/dashboard.ts' // TES-640, TES-725: the project dashboard, defined in code; TES-817 the organization's
import { HANDBOOK_MEETING_TYPES, HANDBOOK_PRIORITIES } from './seed/handbook-pages.ts' // TES-650: the handbook's Priority and Meeting type fields
// WS-G (0.15): the website forms (seven private types), their settings and submissions.
import { DEMO_FORM_TYPES, DEMO_FORMS, DEMO_FORM_SETTINGS, seedSubmissions, seedRefusedUpload } from './seed/forms.ts'
import { runScan } from '../files/orphans.ts' // TES-587
import { demoChimeWav } from './seed/audio.ts' // audio-field
import sharp from 'sharp' // TES-548: the near-duplicate copy of a demo picture
import { seedMediaFolders } from './seed/folders.ts' // TES-546: the media library in folders
import { loadDemoMediaManifest, readDemoMediaCache, type DemoMediaManifest } from './demo-media.ts' // TES-550: the Pexels photos and videos, from the cache
import { demoVideo, placeDemoMedia, uploadDemoMedia, type DemoMediaSet } from './seed/photos.ts' // TES-550
// The drawn pictures, the page builder's section types, the pages' sections and the media posts.
import { renderDemoPictures, DEMO_PICTURES, DEMO_FACES, DEMO_LOGOS, PICTURE_META, type PictureKey } from './seed/images.ts'
import { PAGE_SECTIONS, SECTION_PREVIEWS } from './seed/page-sections.ts'
import { demoPageSections } from './seed/demo-pages.ts'
import { DEMO_AUTHORS, MEDIA_POSTS, mediaPosts } from './seed/media-posts.ts'
import { DEMO_NEWS_OPTIONS, NEWS_POSTS, newsPosts } from './seed/news.ts' // TES-558: a NewsArticle and a LiveBlogPosting
import { AUTHOR_SEO, CATEGORY_SEO, PAGE_SEO, POST_SEO, TOPIC_SEO } from './seed/seo.ts' // SEO texts for the site audit
import { agents } from '../agent/index.ts' // TES-694: the demo's call waiting at the organization
import { DEMO_CROSS_ORG, DEMO_OAUTH_GRANT, DEMO_PERSONAL_TOKENS, seedConnections } from './seed/connections.ts' // TES-861
import { seedOrganizationBackups } from './seed/backups.ts' // TES-925
import { DEMO_MCP_SERVERS, seedMcpServer } from './seed/mcp-servers.ts' // TES-1012
import { DEMO_SITE, recordDemoProject } from './seed/made.ts' // TES-922
import { seedUseCases, type SeededUseCase } from './seed/use-cases/index.ts' // the use-case projects next to the Demo site

// ------------------------------------------------------------------------------------------------ L2 field showcase
// TES-188: one document type that uses every field type (0.17: Sanity's types plus the value types), its layout features (tabs, fieldsets, widths) and
// conditional logic. The Studio's field e2e specs (e2e/tests/fields-*.spec.ts) run against it. Owned by L2.
export const SHOWCASE_TYPES: SchemaDefinition['types'] = [
  {
    name: 'showcaseSeo', type: 'object', title: 'SEO fields', description: 'A named object type, reused wherever SEO fields are needed (in code, spread a shared fields array instead).',
    fields: [
      { name: 'title', type: 'string', title: 'Meta title', validation: { max: 60, level: 'warning' } },
      { name: 'description', type: 'text', title: 'Meta description', options: { rows: 2 } },
    ],
  },
  {
    name: 'fieldShowcase', type: 'document', title: 'Field showcase', icon: 'layers',
    description: 'Every field type in one place: a playground for editors and the fixture for the Studio field tests.',
    // TES-810: the event page is on the main site only (`_sites`), so the Journal neither routes it nor lists it in its
    // sitemap or SEO audit.
    siteScoped: true,
    groups: [
      { name: 'basics', title: 'Basics', default: true }, { name: 'choice', title: 'Choice' }, { name: 'content', title: 'Content' },
      { name: 'relations', title: 'Relations' }, { name: 'layout', title: 'Layout' }, { name: 'logic', title: 'Logic' },
    ],
    fieldsets: [
      { name: 'contact', title: 'Contact', description: 'Grouped in a collapsible fieldset, two columns.', collapsible: true, columns: 2 },
      { name: 'when', title: 'Date and time', collapsible: true, collapsed: true, columns: 3 },
    ],
    preview: { select: { title: 'title', subtitle: 'summary' } },
    fields: [
      // basics
      { name: 'intro', type: 'message', title: 'About this type', group: 'basics', tone: 'info',
        description: 'Each tab shows one **category** of field types. Try the *Logic* tab for conditional fields.' } as any,
      { name: 'title', type: 'string', title: 'Title', group: 'basics', placeholder: 'A short, clear title', validation: { required: true, max: 80 } } as any,
      { name: 'slug', type: 'slug', group: 'basics', options: { source: 'title' }, width: '1/2' } as any,
      { name: 'accent', type: 'color', group: 'basics', palette: ['#4f46e5', '#0ea5e9', '#22c55e', '#f59e0b', '#ef4444'], width: '1/2' } as any,
      { name: 'summary', type: 'text', group: 'basics', options: { rows: 3 }, placeholder: 'One or two sentences' } as any,
      { name: 'price', type: 'number', group: 'basics', prepend: '€', step: 0.01, width: '1/3' } as any,
      { name: 'rating', type: 'range', group: 'basics', min: 0, max: 10, step: 1, append: '/ 10', width: '2/3' } as any,
      { name: 'email', type: 'email', group: 'basics', fieldset: 'contact' } as any,
      { name: 'website', type: 'url', group: 'basics', fieldset: 'contact' } as any,
      { name: 'eventDate', type: 'date', title: 'Date', group: 'basics', fieldset: 'when', options: { displayFormat: 'EEE d MMM yyyy' } } as any,
      { name: 'startsAt', type: 'datetime', title: 'Starts at', group: 'basics', fieldset: 'when', options: { displayFormat: 'd. M. yyyy HH:mm' } } as any,
      { name: 'opensAt', type: 'time', title: 'Doors open', group: 'basics', fieldset: 'when' } as any,
      // choice (Sanity: a list of values on a string or an array of strings)
      { name: 'size', type: 'string', group: 'choice', width: '1/2', options: { list: [{ value: 'sm', title: 'Small' }, { value: 'md', title: 'Medium' }, { value: 'lg', title: 'Large' }] } } as any,
      { name: 'align', type: 'string', group: 'choice', width: '1/2', options: { layout: 'radio', direction: 'horizontal', list: [{ value: 'left', title: 'Left' }, { value: 'center', title: 'Center' }, { value: 'right', title: 'Right' }] } } as any,
      { name: 'format', type: 'string', group: 'choice', options: { layout: 'radio', list: [{ value: 'online', title: 'Online' }, { value: 'venue', title: 'At the venue' }, { value: 'hybrid', title: 'Hybrid' }] } } as any,
      { name: 'features', type: 'array', group: 'choice', of: [{ type: 'string' }], options: { list: ['wifi', 'parking', 'catering', 'recording'] } } as any,
      { name: 'keywords', type: 'array', group: 'choice', of: [{ type: 'string' }], options: { layout: 'tags' } } as any,
      { name: 'country', type: 'string', group: 'choice', width: '1/2', options: { list: [{ value: 'sk', title: 'Slovakia' }, { value: 'cz', title: 'Czechia' }, { value: 'at', title: 'Austria' }, { value: 'de', title: 'Germany' }] } } as any,
      { name: 'featured', type: 'boolean', group: 'choice', width: '1/2' } as any,
      { name: 'agree', type: 'boolean', title: 'Terms', group: 'choice', options: { layout: 'checkbox' }, onLabel: 'The speaker agreed to be recorded' } as any,
      // content
      { name: 'body', type: 'array', group: 'content', of: [{ type: 'block', options: { styles: ['normal', 'h2', 'h3', 'blockquote'] } }] } as any,
      { name: 'cover', type: 'image', group: 'content', options: { hotspot: true }, width: '1/2' } as any,
      { name: 'brochure', type: 'file', group: 'content', width: '1/2', options: { maxSize: 5 * 1048576 } } as any,
      { name: 'photos', type: 'array', group: 'content', options: { layout: 'grid' }, validation: { max: 12 },
        of: [{ type: 'image', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string', title: 'Alternative text' }, { name: 'caption', type: 'string' }] }] } as any,
      { name: 'video', type: 'embed', group: 'content' } as any,
      { name: 'clip', type: 'video', title: 'Clip', group: 'content', options: { external: true } } as any, // TES-386
      { name: 'episode', type: 'audio', title: 'Audio', group: 'content', options: { maxDuration: 3600 } } as any, // audio-field
      // TES-391: the code field (TES-384) and social posts (TES-388: stored snapshots, shown as cards without third-party scripts).
      { name: 'snippet', type: 'code', title: 'Code', group: 'content', options: { languages: [{ title: 'TypeScript', value: 'typescript' }, { title: 'Shell', value: 'sh' }, { title: 'GROQ', value: 'groq' }], language: 'typescript', withFilename: true } } as any,
      { name: 'posts', type: 'array', title: 'Social posts', group: 'content', of: [{ type: 'embed', options: { providers: ['social'] } }], validation: { max: 6 } } as any,
      { name: 'data', type: 'json', title: 'Raw data', group: 'content' } as any,
      // relations
      { name: 'author', type: 'reference', group: 'relations', to: [{ type: 'author' }], width: '1/2' } as any,
      { name: 'owner', type: 'user', group: 'relations', width: '1/2' } as any,
      { name: 'related', type: 'array', group: 'relations', of: [{ type: 'reference', to: [{ type: 'post' }, { type: 'page' }] }], validation: { max: 5 } } as any,
      { name: 'cta', type: 'link', title: 'Call to action', group: 'relations' } as any,
      { name: 'topics', type: 'array', group: 'relations', of: [{ type: 'reference', to: [{ type: 'topic' }] }] } as any,
      { name: 'venue', type: 'geopoint', group: 'relations' } as any,
      { name: 'area', type: 'geopoint', title: 'Area', group: 'relations', options: { geometry: 'polygon', defaultCenter: { lat: 48.1486, lng: 17.1077 }, defaultZoom: 13 } } as any, // TES-385
      // TES-445: the country field (an ISO 3166-1 alpha-2 code) and an array of country (a multi-select).
      { name: 'hostCountry', type: 'country', title: 'Host country', group: 'relations', width: '1/2', options: { priority: ['SK', 'CZ', 'AT'] } } as any,
      { name: 'audience', type: 'array', title: 'Audience countries', group: 'relations', width: '1/2', of: [{ type: 'country', options: { priority: ['SK', 'CZ', 'AT'] } }] } as any,
      // layout (Sanity: objects, and arrays of named objects)
      { name: 'details', type: 'object', group: 'layout', options: { layout: 'row' }, fields: [{ name: 'capacity', type: 'number' }, { name: 'room', type: 'string' }] } as any,
      { name: 'ticket', type: 'object', group: 'layout', options: { layout: 'table' }, fields: [{ name: 'tier', type: 'string' }, { name: 'price', type: 'number' }, { name: 'seats', type: 'number' }] } as any,
      { name: 'speakers', type: 'array', group: 'layout', validation: { max: 4 },
        of: [{ type: 'object', name: 'speaker', fields: [{ name: 'name', type: 'string', validation: { required: true } }, { name: 'role', type: 'string' }, { name: 'website', type: 'url' }] }] } as any,
      { name: 'faq', type: 'array', title: 'FAQ', group: 'layout', of: [{ type: 'object', name: 'faqItem', fields: [{ name: 'question', type: 'string' }, { name: 'answer', type: 'text' }] }] } as any,
      { name: 'agenda', type: 'array', group: 'layout', of: [{ type: 'object', name: 'slot', fields: [{ name: 'time', type: 'time' }, { name: 'topic', type: 'string' }] }] } as any,
      { name: 'sections', type: 'array', group: 'layout', validation: { max: 6 }, of: [
        { type: 'object', name: 'textBlock', title: 'Text', fields: [{ name: 'heading', type: 'string' }, { name: 'text', type: 'text' }] },
        { type: 'object', name: 'quoteBlock', title: 'Quote', fields: [{ name: 'quote', type: 'text' }, { name: 'by', type: 'string' }] },
        { type: 'object', name: 'imageBlock', title: 'Image', fields: [{ name: 'image', type: 'image' }, { name: 'caption', type: 'string' }] },
      ] } as any,
      { name: 'seo', type: 'showcaseSeo', title: 'SEO', group: 'layout' } as any,
      // logic
      { name: 'hasCta', type: 'boolean', title: 'Show a call to action', group: 'logic' } as any,
      { name: 'ctaKind', type: 'string', title: 'Kind', group: 'logic', width: '1/2', options: { layout: 'radio', direction: 'horizontal', list: [{ value: 'link', title: 'Link' }, { value: 'button', title: 'Button' }] },
        hidden: { field: 'hasCta', op: '!=', value: true } } as any,
      { name: 'ctaLabel', type: 'string', title: 'Button label', group: 'logic', width: '1/2',
        hidden: { any: [{ field: 'hasCta', op: '!=', value: true }, { field: 'ctaKind', op: '!=', value: 'button' }] },
        validation: { required: { field: 'hasCta', op: '==', value: true } } } as any,
      { name: 'locked', type: 'boolean', title: 'Lock the notes', group: 'logic' } as any,
      { name: 'notes', type: 'text', group: 'logic', readOnly: { field: 'locked', op: '==', value: true } } as any,
    ],
  },
]
// ------------------------------------------------------------------------------------------------ end L2 field showcase

/**
 * TES-351: the article blocks of long texts (post bodies and, TES-443, handbook pages): text, an inline image, the
 * built-in gallery, embed, code, table, video (TES-391), audio and file (TES-722) types, and two schema-defined objects.
 */
const ARTICLE_BLOCKS: MemberDef[] = [
  { type: 'block' },
  { type: 'image', name: 'inlineImage', fields: [{ name: 'caption', type: 'string' }, { name: 'alt', type: 'string' }] },
  { type: 'gallery', options: { hotspot: true } }, // TES-685: a focal point and crop per image (the photo story uses them)
  { type: 'embed' },
  { type: 'code' },
  { type: 'table' },
  { type: 'video', options: { external: true } }, // TES-391
  { type: 'audio' }, { type: 'file' }, // TES-722: a recording and an attachment from "/", a drop or a paste
  { type: 'object', name: 'callout', description: 'A highlighted note: info, warning or success', fields: [
    { name: 'tone', type: 'string', options: { list: ['info', 'warning', 'success'] }, validation: { required: true } },
    { name: 'text', type: 'text', validation: { required: true } },
  ] },
  { type: 'object', name: 'divider', description: 'A break between sections', fields: [
    { name: 'style', type: 'string', initialValue: 'line', options: { list: [{ value: 'line', title: 'Line' }, { value: 'dots', title: 'Dots' }, { value: 'space', title: 'Space' }], layout: 'radio' } },
  ] },
]
/** TES-722: the handbook's pages and the backlog items' notes add Notion's toggles and a table of contents (to-dos are on in every text). */
// TES-723: and columns, equations and buttons (the handbook's pages add a breadcrumb: they are a page tree).
const HANDBOOK_BLOCKS: MemberDef[] = [...ARTICLE_BLOCKS, { type: 'toggle' }, { type: 'tableOfContents' }, ...LAYOUT_BLOCKS.filter((m) => m.type !== 'breadcrumb')]
/**
 * TES-482: what the text of posts and guide pages may mention (`@`) and link: other pages of the websites. The block
 * member lists them; the handbook (a Notion-style type) uses `editor.mentions: true` instead.
 */
const LINKED_TYPES = [{ type: 'post' }, { type: 'page' }, { type: 'guide' }, { type: 'author' }]
const LINKED_BLOCK: MemberDef = { type: 'block', of: [{ type: 'mention', to: LINKED_TYPES }], options: { links: { internal: { to: LINKED_TYPES } } } }
/**
 * TES-555: the example plugin Blocks kit (examples/plugins/blocks-kit, in the demo config plugins/separe.config.mjs): its
 * call to action in post bodies, its pricing table in the page builder. The seed turns it on in the Demo site; where it
 * is not loaded (`separe demo` without the demo config), the members and the content that uses them are left out.
 */
export const BLOCKS_KIT = { plugin: 'blocks-kit', block: 'kitCallToAction', section: 'kitPricingTable' } as const
/** Post bodies: the article blocks, with mentions and links to documents in the text, and the Blocks kit call to action. */
const POST_BLOCKS: MemberDef[] = [LINKED_BLOCK, ...ARTICLE_BLOCKS.slice(1), { type: BLOCKS_KIT.block }]

/** TES-443: the teams of the editorial handbook (its "By team" board). */
const HANDBOOK_TEAMS = [{ value: 'editorial', title: 'Editorial' }, { value: 'seo', title: 'SEO' }, { value: 'design', title: 'Design' },
  { value: 'development', title: 'Development' }, { value: 'localization', title: 'Localization' }, { value: 'operations', title: 'Operations' }]

export const DEMO_SCHEMA: SchemaDefinition = {
  types: [
    {
      name: 'siteSettings', type: 'document', singleton: 'perSite', title: 'Site settings', icon: 'settings', // WS-C: one per site
      description: 'Global settings: site name, tagline, contact and social links. The navigation is in Menus.',
      options: { comments: false }, // TES-623: every type has comments while the module is on; the site settings opt out
      fields: [
        { name: 'siteName', type: 'string', localized: true, validation: { required: true, max: 60 } },
        { name: 'tagline', type: 'string', localized: true },
        { name: 'logo', type: 'image' },
        { name: 'contactEmail', type: 'email' },
        { name: 'social', type: 'array', of: [{ type: 'object', name: 'socialLink', fields: [
          { name: 'network', type: 'string', options: { list: ['instagram', 'linkedin', 'x', 'youtube', 'github'] }, validation: { required: true } },
          { name: 'url', type: 'url', validation: { required: true } },
        ] }] },
        // TES-354: SEO site defaults (the SEO plugin's seoSite type): title template, homepage description, share image, logo.
        { name: 'seo', type: 'seoSite', title: 'SEO' },
      ],
    },
    {
      name: 'author', type: 'document', title: 'Author', icon: 'user', description: 'People who write posts.',
      preview: { select: { title: 'name', subtitle: 'role', media: 'avatar' } },
      options: { schedule: false }, // 0.29: author profiles change right away; no single-document schedules
      fields: [
        { name: 'name', type: 'string', validation: { required: true } },
        { name: 'slug', type: 'slug', options: { source: 'name' } },
        { name: 'role', type: 'string' },
        { name: 'avatar', type: 'image', options: { hotspot: true } },
        { name: 'bio', type: 'text', localized: true, options: { rows: 3 } },
        { name: 'country', type: 'reference', to: [{ type: 'country' }], description: 'Where the author is based.' }, // WS-H: a term reference
        // TES-483: the author's account. Its public profile (bio, links, the team profile fields) shows on the author page.
        { name: 'profile', type: 'user', title: 'Studio user', description: 'The account of this author. The website shows their public profile on the author page; guest authors have none.' },
        { name: 'seo', type: 'seo', title: 'SEO' }, // an author page is a page with a URL (/authors/{slug})
      ],
    },
    // TES-483: the custom profile fields of the team (the profiles module). `audience` says who reads each field.
    {
      name: 'teamProfile', type: 'object', profile: true, title: 'Team profile',
      description: 'Custom profile fields of the people who work on the Demo site. Each field says who sees it: the website, the team, or only the person and administrators.',
      fields: [
        { name: 'tagline', type: 'string', title: 'Tagline', localized: true, audience: 'public', description: 'One line under the name on the author page.', validation: { max: 80 } },
        { name: 'expertise', type: 'array', title: 'Writes about', of: [{ type: 'string' }], options: { layout: 'tags' }, audience: 'public', validation: { max: 6 } },
        { name: 'workingHours', type: 'string', title: 'Working hours', audience: 'members', description: 'When the team can reach you.' },
        { name: 'emergencyContact', type: 'string', title: 'Emergency contact', audience: 'private', description: 'Who to call if something happens to you. Only you and administrators see it.' },
      ],
    },
    // WS-H: taxonomies. Terms are documents with built-in title/slug/code/description/parent/order fields.
    {
      name: 'topic', type: 'document', title: 'Topic', taxonomy: { hierarchical: true, maxDepth: 3 },
      description: 'What a post is about. Hierarchical: a post tagged "Next.js" also shows up under "Web development" and "Technology".',
      fields: [
        { name: 'color', type: 'color', description: 'Accent used for topic pills on the website.' },
        { name: 'seo', type: 'seo', title: 'SEO' }, // a topic page is a page with a URL (/topics/{slug})
      ],
    },
    {
      name: 'country', type: 'document', title: 'Country', icon: 'globe', taxonomy: {},
      description: 'Code list of countries; code is the ISO 3166-1 alpha-2 code (SK, CZ, …).',
      fields: [{ name: 'flag', type: 'string', description: 'Flag emoji' }],
    },
    {
      // A hierarchical taxonomy of two levels (Guides › Writing): the built-in term fields (title, slug, description as the
      // lead of the category page, parent), the tree manager in the Studio, and separe::descendants for a parent's page.
      name: 'category', type: 'document', title: 'Category', icon: 'tag', taxonomy: { hierarchical: true, maxDepth: 2 },
      description: 'The section a post belongs to (News, Guides, Podcast), with subcategories such as Guides › Writing. Every category has a page that lists its posts and its subcategories\' posts (/categories/{slug}).',
      // A category page is a page with a URL, so it has Content and SEO tabs like posts and pages (texts: ./seed/seo.ts).
      // The built-in term fields are on the default tab, Content.
      groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
      fields: [
        { name: 'color', type: 'color', group: 'content', description: 'A subcategory without one takes its parent\'s colour on the website.' },
        { name: 'seo', type: 'seo', title: 'SEO', group: 'seo', options: { search: false } },
      ],
    },
    {
      name: 'post', type: 'document', title: 'Blog post', icon: 'edit',
      description: 'A news or blog article. Friendly, concise tone; 400-1200 words.',
      i18n: 'document', siteScoped: true, // WS-C: one document per language, published per site
      translationSync: true, // TES-247: date, author, categories, topics and the image follow the source; tags stay per language
      perDocumentVisibility: true, // TES-455: a post can be private (the demo's "Internal roadmap"); public by default
      ai: { requireHumanReview: true }, // TES-560: an AI-written version goes live only after a person reviewed it
      groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
      featuredImage: 'mainImage', // 0.43 (TES-413): the post's presentation image (lists, references, the SEO share image)
      preview: { select: { title: "separe::locale(title, 'en')", subtitle: 'author', media: 'mainImage' } }, // TES-569: "Mira Novak and 1 other"
      // The article layout: the title, the excerpt as the lead and the text in a writing canvas; the rest in panels in
      // the sidebar (what a writer needs while writing) and below the article (docs/guides/studio/editor.md).
      editor: {
        mode: 'article', title: 'title', lead: 'excerpt', body: 'body', image: 'mainImage',
        panels: [
          { name: 'post', title: 'Post', fields: ['slug', 'plannedFor', 'updatedAt', 'isAccessibleForFree'] },
          { name: 'byline', title: 'Byline', fields: ['author'] },
          { name: 'organize', title: 'Categories and tags', fields: ['categories', 'topics', 'tags'] },
          { name: 'listen', title: 'Audio and live coverage', position: 'below', fields: ['audio', 'liveUpdates'], collapsed: true },
          { name: 'readers', title: 'Notes for readers', position: 'below', fields: ['corrections'] }, // the built-in corrections log
          // On the Content tab, below the article; the SEO tab keeps the field in its form.
          { name: 'seo', title: 'SEO and sharing', position: 'below', group: 'content', fields: ['seo'], collapsed: true },
        ],
      },
      orderings: [{ name: 'newest', title: 'Newest', by: [{ field: 'publishedAt', direction: 'desc' }] }],
      options: {
        corrections: true, // TES-567: a corrections and updates log (the built-in field `corrections`); the Studio asks "What changed?" on a republish
        dates: { published: 'publishedAt', updated: 'updatedAt', planned: 'plannedFor' }, // 0.29: WordPress-like publishing dates; TES-501: the planned date of a draft (the publishing calendar)
        og: { template: DEMO_OG_TEMPLATE, eyebrow: 'categories[0]->title' }, // 0.44 (TES-414): the generated share card
      },
      fields: [
        { name: 'title', type: 'string', group: 'content', validation: [{ required: true, max: 120 }, { max: 70, level: 'warning', message: 'Titles over 70 characters get truncated in search results' }] },
        { name: 'slug', type: 'slug', options: { source: 'title' }, group: 'content', validation: { required: true } },
        { name: 'publishedAt', type: 'datetime', group: 'content', validation: { required: true }, description: 'Set on the first publish when empty. A future date schedules the publish; a past date back-dates it.' },
        { name: 'updatedAt', type: 'datetime', group: 'content', options: { translate: 'ignore' }, description: 'Last significant update. Set on every publish unless it is a minor change.' },
        { name: 'plannedFor', type: 'date', title: 'Planned for', group: 'content', options: { translate: 'ignore' }, description: 'When the draft is due. The publishing calendar shows the draft on this day; publishing leaves it alone.' }, // TES-501
        // TES-482: a two-way relation: the author's document shows its posts as the computed property "Posts".
        // TES-569: the byline: authors (the first is the lead author), then photos and editing credits. Writes take an id too.
        { name: 'author', type: 'byline', title: 'Byline', to: [{ type: 'author' }], group: 'content', validation: { required: true }, inverse: { name: 'posts', title: 'Posts' },
          description: 'Who wrote it, in the order to show them, and who took the photos or edited it.' },
        { name: 'categories', type: 'array', group: 'content', of: [{ type: 'reference', to: [{ type: 'category' }] }], validation: { max: 3 },
          options: { primary: true }, description: 'Pick the most specific category; its parent is implied. Star the main one: it is the primary category for breadcrumbs, the article section and {category} URLs.' }, // 0.44 (TES-424): adds primaryCategory
        { name: 'topics', type: 'array', of: [{ type: 'reference', to: [{ type: 'topic' }], options: { allowCreate: true } }], validation: { max: 5 }, group: 'content', description: 'Pick the most specific topics; parents are implied.' }, // WS-H
        { name: 'tags', type: 'array', group: 'content', of: [{ type: 'string' }], options: { layout: 'tags', translate: 'translate', search: { weight: 4 } }, validation: { unique: true } }, // TES-432: tags weigh more than body text
        { name: 'mainImage', type: 'image', group: 'content', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string', validation: { required: true, message: 'Alt text is required for accessibility' } }] },
        // TES-859: on the Content and SEO tabs (one value): the SEO plugin falls back to it for the meta description.
        { name: 'excerpt', type: 'text', group: ['content', 'seo'], options: { rows: 3, search: { weight: 6 } }, validation: { max: 300 } }, // TES-432: the excerpt ranks right after the title
        { name: 'audio', type: 'audio', title: 'Listen', group: 'content', description: 'An audio version of the post or a podcast episode.' }, // audio-field
        // TES-558: a members-only story (off) is marked as paywalled for search engines; empty on most posts.
        { name: 'isAccessibleForFree', type: 'boolean', title: 'Free to read', group: 'content', options: { translate: 'ignore' },
          description: 'Off: the story is for members, and search engines learn which part is paywalled. Leave it empty on ordinary posts.' },
        // TES-558: live coverage: the updates of a live blog (the SEO plugin's LiveBlogPosting reads them).
        { name: 'liveUpdates', type: 'array', title: 'Live updates', group: 'content', description: 'For live coverage: one entry per update, with its time.',
          of: [{ type: 'object', name: 'liveUpdate', title: 'Update', fields: [
            { name: 'time', type: 'datetime', validation: { required: true } },
            { name: 'headline', type: 'string', validation: { required: true, max: 120 } },
            { name: 'text', type: 'text', options: { rows: 3 } },
          ] }] },
        // TES-351: article blocks: the built-in gallery, embed, code and table types next to schema-defined objects.
        // TES-482: `@` mentions a post, a page, a guide page or an author in the text; links can point at them too.
        { name: 'body', type: 'array', group: 'content', of: POST_BLOCKS },
        { name: 'seo', type: 'seo', title: 'SEO', group: 'seo', options: { search: false } }, // TES-432: meta titles repeat the title; not searched
      ],
    },
    {
      name: 'page', type: 'document', title: 'Page', icon: 'file', description: 'Landing and static pages assembled from sections (page builder).',
      siteScoped: true, // WS-C
      perDocumentVisibility: true, // TES-455: any page can be made private from its menu (a private page hides its child pages too); public by default
      // 0.43: a page tree (built-in parent and order; the desk shows the tree). Nesting gives hierarchical URLs
      // (/about/team) through the "/{path}" permalink (WS-K), which reads the built-in parent.
      tree: { maxDepth: 4 },
      featuredImage: true, // 0.43 (TES-413): a built-in featuredImage field (hotspot, alt) at the top of the editor
      // 0.44 (TES-422): Content and SEO tabs, like posts (the featured image shows on Content, the default group).
      groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
      options: { og: { template: DEMO_OG_TEMPLATE } }, // 0.44 (TES-414): the generated share card
      preview: { select: { title: "separe::locale(title, 'en')", subtitle: 'slug.current' } },
      fields: [
        { name: 'title', type: 'string', localized: true, group: 'content', validation: { required: true } },
        { name: 'slug', type: 'slug', options: { source: 'title' }, group: 'content', validation: { required: true } },
        // WS-G page builder: an array of named objects with previews and presets; a section's layout variant is an ordinary
        // string field with a list (its items' preview images are filled in by seed()).
        // WS-G page builder: an array of named objects with previews and presets; a section's layout variant is an ordinary
        // string field with a list (its items' preview images are filled in by seed()). Sixteen section
        // types (src/cli/seed/page-sections.ts), rendered by examples/next-site.
        // TES-555: and the Blocks kit pricing table, a section type from a plugin (its picker thumbnail, variants and presets come with the type).
        { name: 'sections', type: 'array', group: 'content', description: 'Page sections, top to bottom. Hide a section to take it off the site without deleting it.', of: [...PAGE_SECTIONS, { type: BLOCKS_KIT.section }], options: { search: { weight: 2 } } }, // TES-432: section headings and text
        { name: 'seo', type: 'seo', title: 'SEO', group: 'seo', options: { search: false } },
      ],
    },
    // WS-G (0.15): one website form = one private type, defined in the frontend's code with defineForm (the same
    // calls as examples/next-site/lib/forms.ts, src/cli/seed/forms.ts). Submissions are never readable without a token.
    ...DEMO_FORM_TYPES,
    {
      name: 'cta', type: 'object', title: 'Call to action',
      fields: [{ name: 'label', type: 'string', localized: true }, { name: 'href', type: 'url', options: { allowRelative: true } }],
    },
    {
      name: 'seo', type: 'object', title: 'SEO',
      fields: [
        { name: 'metaTitle', type: 'string', localized: true, validation: { max: 60, level: 'warning' } },
        { name: 'metaDescription', type: 'text', localized: true, validation: { max: 160, level: 'warning' } },
        { name: 'ogImage', type: 'image' },
        { name: 'noIndex', type: 'boolean' },
      ],
    },
    ...SHOWCASE_TYPES, // L2 field showcase
    // 0.43 (TES-379): the editorial handbook, a private knowledge base. A private type in production
    // (`visibility: 'private'`): the team reads it in the Studio, the websites and public tokens never see it, and the AI
    // assistant searches it as its knowledge source (Settings › AI).
    {
      name: 'handbook', type: 'document', title: 'Handbook page', icon: 'book-open', tree: { maxDepth: 4 }, visibility: 'private',
      description: 'The editorial handbook: how the team writes, publishes and looks after the two sites. Private: the team reads it, the websites never do.',
      // 0.54 (TES-443): Notion-style pages (cover, emoji icon, properties, table and board views). TES-650: every property is
      // a field of the type: the meeting pages' date, type, facilitator, decisions and action items too.
      // The properties show one field of each kind a property can be: select, person, multi-select, tags, dates,
      // number, checkbox, references and URL (src/cli/seed/handbook-pages.ts fills them in).
      // TES-482: `mentions` lets the body mention and link any document; `related` shows on the other page as "Related from".
      // TES-482 (N2): pages with backlog items show them (Backlog), how many are open, the next due date and whether one is overdue.
      editor: { mode: 'document', properties: ['state', 'owner', 'team', 'audience', 'tags', 'reviewedAt', 'reviewDue', 'readingTime', 'confidential', 'related', 'relatedFrom', 'backlog', 'openItems', 'nextItemDue', 'overdue', 'sourceUrl', 'summary',
        'priority', 'meetingDate', 'meetingType', 'facilitator', 'decisions', 'actionItemsDone'],
        icon: true, cover: true, mentions: true },
      fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'state', type: 'string', title: 'State', options: { list: [{ value: 'current', title: 'Current' }, { value: 'review', title: 'Needs review' }, { value: 'outdated', title: 'Outdated' }] } },
        { name: 'owner', type: 'user', title: 'Owner', description: 'Who keeps this page up to date.' },
        { name: 'team', type: 'string', title: 'Team', options: { list: HANDBOOK_TEAMS } },
        { name: 'audience', type: 'array', title: 'Audience', of: [{ type: 'string' }], options: { list: ['Editors', 'Authors', 'Translators', 'Developers', 'New starters'] } },
        { name: 'tags', type: 'array', title: 'Tags', of: [{ type: 'string' }], options: { layout: 'tags' } },
        { name: 'reviewedAt', type: 'date', title: 'Last reviewed' },
        { name: 'reviewDue', type: 'date', title: 'Review due' },
        { name: 'readingTime', type: 'number', title: 'Reading time', description: 'Minutes.' },
        { name: 'confidential', type: 'boolean', title: 'Confidential', description: 'Core team only: not for freelancers or partners.' },
        { name: 'related', type: 'array', title: 'Related pages', of: [{ type: 'reference', to: [{ type: 'handbook' }] }], validation: { max: 5 }, inverse: { name: 'relatedFrom', title: 'Related from' } },
        { name: 'sourceUrl', type: 'url', title: 'Source' },
        { name: 'summary', type: 'text', options: { rows: 2 }, description: 'One or two sentences: the question this page answers.' },
        // TES-650: what only some pages fill in (the properties stay hidden while empty): a priority (the Priorities board)
        // and a meeting's facts (the Meeting notes view).
        { name: 'priority', type: 'string', title: 'Priority', options: { list: [...HANDBOOK_PRIORITIES] } },
        { name: 'meetingDate', type: 'date', title: 'Meeting date' },
        { name: 'meetingType', type: 'string', title: 'Meeting type', options: { list: [...HANDBOOK_MEETING_TYPES] } },
        { name: 'facilitator', type: 'user', title: 'Facilitator' },
        { name: 'decisions', type: 'number', title: 'Decisions' },
        { name: 'actionItemsDone', type: 'boolean', title: 'Action items done' },
        // TES-482 (N2): computed properties over the page's backlog items (an item's `page` shows here as Backlog): a rollup
        // counts the open ones, another finds the next due date, and a formula flags the page when that date has passed.
        { name: 'openItems', type: 'rollup', title: 'Open items', description: 'Backlog items of this page that are not done.', options: { relation: 'backlog', calc: 'count', where: 'status != "done"' } },
        { name: 'nextItemDue', type: 'rollup', title: 'Next item due', description: 'The earliest due date of the open backlog items.', options: { relation: 'backlog', property: 'due', calc: 'earliest', where: 'status != "done"' } },
        { name: 'overdue', type: 'formula', title: 'Overdue', description: 'An open backlog item is past its due date.', options: { expression: 'defined(nextItemDue) && nextItemDue < string::split(now(), "T")[0]', returns: 'boolean' } },
        // TES-443: the article blocks of posts, for long pages; TES-522 (0.77): linked views of other databases.
        // TES-482 (N4): synced blocks show a snippet's body (Support contacts) in several pages.
        { name: 'body', type: 'array', of: [...HANDBOOK_BLOCKS, { type: 'breadcrumb' }, { type: 'databaseView' }, { type: 'syncedBlock', to: [{ type: 'snippet' }] }] },
      ],
    },
    // TES-482 (N2): the handbook's backlog, a small project tracker. Each item belongs to a handbook page, which shows it
    // under Backlog with its rollups (open items, next due date) and the Overdue formula. Private, like the handbook.
    // TES-828: "Backlog item", not "Task": Work › Tasks is the queue of what waits for a person.
    {
      name: 'backlogItem', type: 'document', title: 'Backlog item', icon: 'square-check', visibility: 'private',
      description: 'Work on the editorial handbook. Each backlog item belongs to a handbook page. Private: the team reads it, the websites never do.',
      editor: { mode: 'document', properties: ['status', 'assignee', 'due', 'points', 'page'] },
      fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'status', type: 'string', title: 'Status', initialValue: 'todo', options: { list: [{ value: 'todo', title: 'To do' }, { value: 'doing', title: 'In progress' }, { value: 'done', title: 'Done' }] } },
        { name: 'assignee', type: 'user', title: 'Assignee' },
        { name: 'due', type: 'date', title: 'Due' },
        { name: 'points', type: 'number', title: 'Points', description: 'The effort, from 1 to 5.', validation: { min: 1, max: 5 } },
        { name: 'page', type: 'reference', title: 'Handbook page', to: [{ type: 'handbook' }], inverse: { name: 'backlog', title: 'Backlog' } },
        // The article blocks: an image, a gallery, a video, an embed, code, a table and a callout in an item's notes (type "/").
        { name: 'notes', type: 'array', of: HANDBOOK_BLOCKS },
      ],
    },
    // TES-482 (N4): the originals of the handbook's synced blocks. Editing one changes every page that shows it.
    // Private, like the handbook.
    {
      name: 'snippet', type: 'document', title: 'Synced block', icon: 'repeat', visibility: 'private',
      description: 'Content shared by several handbook pages as a synced block: edit it once and every page shows the change. Private: the websites never read it.',
      fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'body', type: 'array', of: [{ type: 'block' }] },
      ],
    },
    // 0.43 (TES-412): the user guide, a translatable page tree (one document per language, one tree per language). Its
    // German pages are the demo's localization sample; one branch is left untranslated on purpose.
    {
      name: 'guide', type: 'document', title: 'Guide page', icon: 'circle-help', tree: { maxDepth: 3 }, i18n: 'document',
      perDocumentVisibility: true, // TES-477: the private section "Internal notes"; its pages inherit from it
      description: 'The user guide of the Separe Demo, in English and German. Each language has its own page tree.',
      fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'slug', type: 'slug', options: { source: 'title' } },
        { name: 'summary', type: 'text', options: { rows: 2 } },
        // TES-482: guide pages link and mention each other; TES-723: columns, equations, buttons and a breadcrumb.
        { name: 'body', type: 'array', of: [LINKED_BLOCK, ...LAYOUT_BLOCKS] },
      ],
    },
    // TES-684: published legal texts, locked in the schema (options.locked; src/cli/seed/policies.ts).
    POLICY_TYPE,
    // TES-559: press releases, held back by their embargo time (options.embargo; src/cli/seed/press.ts).
    PRESS_RELEASE_TYPE,
    // TES-858: client projects: a public case study and a private Internal tab (src/cli/seed/projects.ts).
    PROJECT_TYPE,
  ],
}

// WS-C: the sites of the demo (mirrored by examples/next-site/separe.routing.json). The
// websites are English and German (/de), so the Next.js example shows field-level (pages, settings) and document-level
// (posts, the user guide) translations, the language switcher and hreflang. Untranslated content falls back to English.
const DEMO_SITES = [
  { id: 'main', name: 'Separe Demo', url: 'http://localhost:3000', previewUrl: 'http://localhost:3000/api/draft-mode/enable?site=main&redirect={path}' },
  { id: 'blog', name: 'Separe Journal', url: 'http://blog.localhost:3000', previewUrl: 'http://blog.localhost:3000/api/draft-mode/enable?site=blog&redirect={path}',
    i18n: { frontPage: 'home-blog' } }, // WS-K: the blog's own front page
]

/** The journal's own sitemap settings (SEO plugin, `sites[].sitemap`); the main site uses the project's. */
/**
 * 0.99 (TES-557): the demo's feeds (the feeds module): blog posts have a feed with the full text at /blog/feed.xml, the
 * site-wide feed (/feed.xml) carries summaries, and every topic and author page has its own feed
 * (/topics/<slug>/feed.xml, /authors/<slug>/feed.xml). The journal's feeds have their own title.
 */
export const DEMO_FEEDS = { types: { post: { enabled: true, fullContent: true } }, terms: true, authors: true, sites: [{ site: 'blog', title: 'Separe Journal' }],
  // 0.100 (TES-656): a custom feed: every blog post as JSON and CSV (a spreadsheet of the posts), at /feeds/posts-export.json
  // and .csv on each website: references give a name or title, lists a list (CSV: joined by |), the image its URL.
  custom: { 'posts-export': { type: 'post', title: 'Blog posts export', formats: ['json', 'csv'] as ('json' | 'csv')[], fields: [
    { name: 'id', path: '_id' }, { name: 'title', path: 'title' }, { name: 'url', path: '_url' }, { name: 'published', path: '_published' },
    { name: 'authors', path: '_authors' }, { name: 'categories', path: 'categories[]' }, { name: 'tags', path: 'tags[]' }, { name: 'image', path: 'mainImage' }, { name: 'excerpt', path: 'excerpt' },
  ] } } }
/**
 * The SEO plugin's values per site: the header of each llms.txt, and the journal's sitemap, which lists its posts first and
 * daily and leaves the topic pages to the main site (the main site keeps the project's sitemap settings).
 */
export const DEMO_SEO_SITES = [
  { site: 'main', summary: 'The Separe Demo: a content platform and headless CMS, and the services of the team behind it.', notes: 'Prices and dates on this site are sample content.' },
  { site: 'blog', accent: '#c2410c', summary: 'The Separe Journal: short guides on structured content, AI agents and building websites that stay fast.', sitemap: { types: [{ type: 'post', priority: 0.9, changefreq: 'daily' }, { type: 'topic', exclude: true }] } },
]

/** The example's documentation pages (app/[site]/[lang]/guide), in the site defaults of both sites. */
const GUIDE_PAGE = { _key: 'guide', _type: 'seoSitePage', route: '/guide', title: { en: 'Guide', de: 'Anleitung' } }

// WS-K: languages & URLs. A language added later (Settings › Languages & URLs) gets a /<lang> prefix.
const DEMO_I18N = {
  languages: [
    { id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', flag: 'us', enabled: true },
    { id: 'de', tag: 'de-DE', title: 'German', nativeName: 'Deutsch', flag: 'de', enabled: true }, // /de on both sites
  ],
  defaultLanguage: 'en',
  routing: { strategy: 'prefix-except-default' as const, trailingSlash: 'never' as const, untranslated: 'fallback' as const },
  permalinks: {
    post: { pattern: '/blog/{slug}', archive: true, sitemap: { changefreq: 'weekly', priority: 0.7 } },
    page: { pattern: '/{path}', parentField: 'parent' },
    topic: { pattern: '/topics/{slug}', archive: true },
    category: { pattern: '/categories/{slug}' }, // a category page: its description, SEO texts and posts
    author: { pattern: '/authors/{slug}', archive: true }, // TES-483: author pages (the profile and the author's posts)
    // TES-790: the Next.js example's app routes for the event (the field showcase) and the policies, so Preview and
    // Presentation open their pages and the sitemap lists them.
    fieldShowcase: { pattern: '/events/{slug}' },
    policy: { pattern: '/legal/{slug}' },
  },
  frontPage: 'home',
  // The Next.js example's contact page (an app route) is /de/kontakt in German.
  pathnames: { '/contact': { de: '/kontakt' } },
}

/** TES-247: UI strings of the example website (Content → Dictionary). */
export const DEMO_DICTIONARY = {
  'nav.blog': { description: 'Main menu: link to the blog', messages: { en: 'Blog', de: 'Blog' } },
  'nav.topics': { description: 'Main menu: link to the topics', messages: { en: 'Topics', de: 'Themen' } },
  'nav.contact': { description: 'Main menu: link to the contact page', messages: { en: 'Contact', de: 'Kontakt' } },
  'blog.readMore': { messages: { en: 'Read more', de: 'Weiterlesen' } },
  'blog.postCount': { description: 'Under the blog heading', messages: { en: { one: '{count} post', other: '{count} posts' } } },
  'lang.notTranslated': { description: 'Language switcher tooltip', messages: { en: 'Not translated yet' } },
}

/**
 * TES-318: strings the example website registered while it was being built (createMissingKeyReporter and
 * `separe deploy` with i18n.extract), still marked "new" so Content → Dictionary → New has something to review.
 */
export const DEMO_NEW_STRINGS = {
  auto: [
    { key: 'contact.sent', defaultValue: 'Thanks! We will get back to you soon.', description: 'Contact page: after the form is sent' },
    { key: 'footer.newsletter', defaultValue: 'Get new posts by email' },
  ],
  extract: [
    { key: 'post.readingTime', defaultValue: '{minutes} min read', params: ['minutes'] },
    { key: 'search.placeholder', defaultValue: 'Search the blog' },
  ],
}

/**
 * The subcategories of the demo's category taxonomy (id = slug, title in English and German, parent category). Their
 * descriptions and SEO texts are in ./seed/seo.ts (CATEGORY_SEO). News › Events has the Content Summit posts, Guides ›
 * Writing the guides for editors and Guides › Development those for developers.
 */
export const DEMO_SUBCATEGORIES: [string, { en: string; de: string }, string][] = [
  ['events', { en: 'Events', de: 'Veranstaltungen' }, 'news'],
  ['writing', { en: 'Writing', de: 'Schreiben' }, 'guides'],
  ['development', { en: 'Development', de: 'Entwicklung' }, 'guides'],
]

/** Desk structure of the demo: the "Submissions" example (3+ levels: Submissions → per form → list → document). */
export const DEMO_STRUCTURE: Structure = {
  title: 'Content',
  items: [
    { kind: 'document', type: 'siteSettings', title: 'Site settings', icon: 'settings' },
    { kind: 'type', type: 'page', title: 'Pages', icon: 'file-text' },
    // TES-727: the header and footer menus (the Menus plugin; left out where the plugin is off).
    { kind: 'type', type: 'menu', title: 'Menus', icon: 'menu' },
    { kind: 'group', id: 'collections', title: 'Content collections', icon: 'library', children: [
      { kind: 'type', type: 'post', title: 'Blog posts', icon: 'pen-line', ordering: [{ field: 'publishedAt', direction: 'desc' }] },
      { kind: 'type', type: 'author', title: 'Authors', icon: 'user' },
      { kind: 'divider', title: 'Taxonomies' },
      { kind: 'type', type: 'category', title: 'Categories', icon: 'tag' }, // a two-level taxonomy (Guides › Writing)
      { kind: 'type', type: 'topic', title: 'Topics', icon: 'tags' },
      { kind: 'type', type: 'country', title: 'Countries', icon: 'globe' },
      { kind: 'divider' },
      { kind: 'type', type: 'fieldShowcase', title: 'Field showcase', icon: 'sliders-horizontal' }, // L2
    ] },
    // 0.43 (TES-379): the editorial handbook, a private type read by the team only.
    { kind: 'type', type: 'handbook', title: 'Editorial handbook', icon: 'book-open' },
    // TES-482 (N2): the handbook's backlog (a private type too).
    { kind: 'type', type: 'backlogItem', title: 'Handbook backlog', icon: 'square-check' },
    // 0.43 (TES-412): the user guide, a translatable page tree (language switcher in the tree view).
    { kind: 'type', type: 'guide', title: 'User guide', icon: 'circle-help' },
    // TES-684: the policies, a locked type (the padlock shows here).
    { kind: 'type', type: 'policy', title: 'Policies', icon: 'scale' },
    // TES-559: press releases, one under embargo (the Embargoed badge shows here).
    { kind: 'type', type: 'pressRelease', title: 'Press releases', icon: 'megaphone' },
    // TES-858: client projects, with private fields (the Internal tab).
    { kind: 'type', type: 'project', title: 'Client projects', icon: 'briefcase' },
    // TES-826: form submissions live in Submissions (sidebar), not in Content.
    { kind: 'divider' },
    { kind: 'link', title: 'Web', url: 'http://localhost:3000', icon: 'globe' },
  ],
}

/**
 * 0.43: the main site's page tree besides Home, About and About › Team (id = slug, title, parent, order among its
 * siblings, the text of its one rich text section). Published, so /about/careers/open-positions resolves on the website.
 */
export const DEMO_PAGES: [string, string, string | null, number, string][] = [
  ['careers', 'Careers', 'about', 20, 'We are a small team that writes, designs and builds websites. See the open positions below.'],
  ['open-positions', 'Open positions', 'careers', 10, 'We are hiring a content designer (remote, Central European time). Write to hello@example.com.'],
  ['services', 'Services', null, 30, 'Websites from the first sketch to the editorial workflow behind them.'],
  ['web-design', 'Web design', 'services', 10, 'Fast, accessible sites built from structured content.'],
  ['content-strategy', 'Content strategy', 'services', 20, 'A content model, a style guide and a publishing plan your team can keep up.'],
  // The pages the consultation and metrology order forms sit on (src/cli/seed/forms.ts names them).
  ['consultation', 'Book a consultation', 'services', 30, 'Thirty minutes with our team about your website, shop or integration. Pick a topic and a date.'],
  ['metrology', 'Metrology', 'services', 40, 'Calibration of torque wrenches, pressure gauges, calipers and thermometers, with a certificate for every instrument.'],
  // TES-558: a product sold in variants: the ProductGroup preset of the SEO plugin (src/cli/seed/seo.ts).
  ['field-notebook', 'Field notebook', null, 35, 'The Separe field notebook: 120 dotted pages for workshop notes, in A5 and A6.'],
  ['legal', 'Legal', null, 40, 'The legal pages of the Separe Demo.'],
  ['privacy', 'Privacy policy', 'legal', 10, 'We collect only what a form asks for and keep it for 12 months. Ask us to delete it at any time.'],
  ['terms', 'Terms of use', 'legal', 20, 'The demo content is sample text. Do not rely on it.'],
]

/**
 * 0.43 (TES-412): the user guide in English (id, parent, order, title, summary) and the German translations of all but
 * the Publishing branch (localization sample content), so the tree view shows translation status and translating
 * "Scheduled releases" asks to translate its parent first.
 */
export const DEMO_GUIDE: [string, string | null, number, string, string][] = [
  ['guide-start', null, 10, 'Getting started', 'Sign in, find your way around and create your first page.'],
  ['guide-account', 'guide-start', 10, 'Your account', 'Sign in, change your password and set up two-factor authentication.'],
  ['guide-first-page', 'guide-start', 20, 'Your first page', 'Create a page, fill in its fields and preview it.'],
  ['guide-editing', null, 20, 'Editing content', 'Fields, drafts and the history of every change.'],
  ['guide-drafts', 'guide-editing', 10, 'Drafts and history', 'Every change is a draft first. History shows who changed what.'],
  LAYOUT_GUIDE_PAGE, // TES-723: the layout blocks (English only)
  ['guide-publishing', null, 30, 'Publishing', 'Publish now, schedule for later or bundle changes in a release.'],
  ['guide-releases', 'guide-publishing', 10, 'Scheduled releases', 'Group changes and publish them together at a set time.'],
]
/**
 * TES-477: visibility inherited down a page tree. "Internal notes" is private (set on the page); the page below it has
 * no setting of its own and inherits. The websites and the read token never see either.
 */
export const DEMO_GUIDE_INTERNAL: [string, string | null, number, string, string][] = [
  ['guide-internal', null, 40, 'Internal notes', 'Notes for the team that keeps this guide. Private: the websites do not show this section.'],
  ['guide-launch-checklist', 'guide-internal', 10, 'Launch checklist', 'What we check before a new guide page goes live.'],
]
export const DEMO_GUIDE_DE: Record<string, [string, string]> = {
  'guide-start': ['Erste Schritte', 'Anmelden, im Studio zurechtfinden und die erste Seite anlegen.'],
  'guide-account': ['Ihr Konto', 'Anmelden, das Passwort ändern und die Zwei-Faktor-Authentifizierung einrichten.'],
  'guide-first-page': ['Ihre erste Seite', 'Eine Seite anlegen, ihre Felder ausfüllen und die Vorschau ansehen.'],
  'guide-editing': ['Inhalte bearbeiten', 'Felder, Entwürfe und der Verlauf jeder Änderung.'],
  'guide-drafts': ['Entwürfe und Verlauf', 'Jede Änderung ist zuerst ein Entwurf. Der Verlauf zeigt, wer was geändert hat.'],
}
/** TES-482: a heading with a fixed `_key`, so another page can link to this block (`doc:<id>#<key>`). */
const guideHeading = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'h2', markDefs: [], children: [{ _type: 'span', _key: `${key}-text`, text, marks: [] }] })

/** The text of each guide page (Markdown), so the Next.js example renders the guide as docs pages. */
// TES-482: the pages link each other with links to documents (`doc:<id>`, never a URL, so a renamed slug cannot break
// them), mention one another (`@[Title](doc:<id>)`, shown with the page's live title) and link one block: the
// "Two-factor authentication" heading of "Your account" has a fixed `_key`.
export const DEMO_GUIDE_BODY: Record<string, { en: string | unknown[]; de?: string | unknown[] }> = {
  'guide-start': {
    en: 'This guide walks you through the Studio of the Separe Demo, from your first sign-in to your first published page.\n\n## What you need\n\n- A login from your team (every demo login uses the password `demo`)\n- About fifteen minutes\n\n## Where to start\n\nSet up [your account](doc:guide-account) first and turn on [two-factor authentication](doc:guide-account#two-factor). Then create [your first page](doc:guide-first-page).',
    de: 'Diese Anleitung führt Sie durch das Studio der Separe Demo, von der ersten Anmeldung bis zur ersten veröffentlichten Seite.\n\n## Was Sie brauchen\n\n- Einen Zugang von Ihrem Team (jeder Demo-Zugang hat das Passwort `demo`)\n- Etwa fünfzehn Minuten\n\n## Womit Sie anfangen\n\nRichten Sie zuerst [Ihr Konto](doc:guide-account--de) ein und schalten Sie die [Zwei-Faktor-Authentifizierung](doc:guide-account--de#two-factor) ein. Legen Sie dann [Ihre erste Seite](doc:guide-first-page--de) an.' },
  'guide-account': {
    en: ['Sign in with your email and password. Under **Account** you change your password and turn on two-factor authentication.',
      guideHeading('two-factor', 'Two-factor authentication'),
      'Scan the code with an authenticator app and type the six digits it shows. Keep the recovery codes somewhere safe.'],
    de: ['Melden Sie sich mit E-Mail-Adresse und Passwort an. Unter **Konto** ändern Sie Ihr Passwort und schalten die Zwei-Faktor-Authentifizierung ein.',
      guideHeading('two-factor', 'Zwei-Faktor-Authentifizierung'),
      'Scannen Sie den Code mit einer Authenticator-App und geben Sie die sechs Ziffern ein, die sie anzeigt. Bewahren Sie die Wiederherstellungscodes an einem sicheren Ort auf.'] },
  'guide-first-page': {
    en: 'Open **Content › Pages** and choose **New page**. Give it a title; the slug follows.\n\n## Add sections\n\nPages are built from sections: a hero, features, a call to action, rich text, a gallery or a video. Pick one, fill it in and open **Preview** to see the page on the website.',
    de: 'Öffnen Sie **Inhalte › Seiten** und wählen Sie **Neue Seite**. Geben Sie einen Titel ein; der Slug folgt von selbst.\n\n## Sektionen hinzufügen\n\nSeiten bestehen aus Sektionen: ein Hero, Vorteile, ein Call-to-Action, Text, eine Galerie oder ein Video. Wählen Sie eine aus, füllen Sie sie aus und öffnen Sie die **Vorschau**, um die Seite auf der Website zu sehen.' },
  'guide-editing': {
    en: 'Every document has fields: text, images, references to other documents and more. Required fields and limits are checked while you type.',
    de: 'Jedes Dokument hat Felder: Text, Bilder, Verweise auf andere Dokumente und mehr. Pflichtfelder und Grenzen werden schon beim Tippen geprüft.' },
  'guide-drafts': {
    en: 'Your changes are saved as a draft at once. The website shows the published version until you choose **Publish** (see @[Publishing](doc:guide-publishing)).\n\n## History\n\nOpen **History** to see who changed what and when, and restore an earlier version.',
    de: 'Ihre Änderungen werden sofort als Entwurf gespeichert. Die Website zeigt die veröffentlichte Version, bis Sie **Veröffentlichen** wählen.\n\n## Verlauf\n\nUnter **Verlauf** sehen Sie, wer was wann geändert hat, und können eine frühere Version wiederherstellen.' },
  [LAYOUT_GUIDE_PAGE[0]]: { en: LAYOUT_GUIDE_BODY }, // TES-723
  'guide-publishing': {
    en: 'Publish a document when it is ready, schedule it for later, or put several changes in a release that goes live at once.' },
  'guide-releases': {
    en: 'A release groups changes to several documents. Schedule it, and everything in it is published together at the time you set.\n\nThe Demo site has two: *Winter edition* (scheduled) and *Services rewrite* (open).' },
}

/**
 * TES-351: the body of "Readable type for long articles", showing every article block: text, a callout, a gallery, an
 * embed, code, a table, a video (TES-391) and a divider. Markdown strings become Portable Text on write; the blocks are
 * written as values.
 */
function articleBlocksBody(...photos: Record<string, unknown>[]): unknown[] {
  const [a, b, c] = photos
  return [
    'Readable type makes a long article feel shorter. Three settings decide it: the length of a line, the space between the lines and a calm scale of sizes. Here is how we set them on the Separe Journal, with the CSS to copy.',
    '## Measure and rhythm\n\nKeep lines between **60 and 75 characters** and give text room to breathe with a generous `line-height`. ' +
      'For body text, a line height of about 1.5 to 1.7 times the font size works for most fonts; headings need less, because their lines are short.',
    { _type: 'callout', tone: 'info', text: 'Long lines tire the eye: the reader loses the start of the next line on the way back.' },
    '## Three measures side by side\n\nThe same paragraph set at three widths. The middle one reads best. At 45 characters the eye jumps back too often; at 95 it loses its place on the way to the next line.',
    { _type: 'gallery', display: 'grid', images: [
      { ...a, alt: 'A paragraph set 45 characters wide', caption: '45 characters: choppy' },
      { ...b, alt: 'A paragraph set 66 characters wide', caption: '66 characters: comfortable' },
      { ...c, alt: 'A paragraph set 95 characters wide', caption: '95 characters: tiring' },
    ] },
    'MDN explains how line-height is computed, with examples to try:',
    { _type: 'embed', url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/line-height', provider: 'developer.mozilla.org', title: 'line-height - CSS | MDN' },
    '## The CSS\n\nTwo properties do most of the work:',
    { _type: 'code', language: 'css', filename: 'article.css', highlightedLines: [2, 3], code: '.article {\n  max-width: 66ch;\n  line-height: 1.6;\n  margin-inline: auto;\n}' },
    'The `ch` unit is the width of the zero in the current font, so `66ch` keeps about 66 characters on a line whatever the font size. Because the width follows the text, the measure stays right when a reader zooms in.',
    '## A type scale\n\nPick a ratio and stick to it:',
    { _type: 'table', headerRow: true, caption: 'A 1.25 (major third) scale from a 16 px base', rows: [
      { cells: ['Step', 'Size', 'Use'] }, { cells: ['0', '16 px', 'Body text'] }, { cells: ['1', '20 px', 'Lead paragraph, h4'] },
      { cells: ['2', '25 px', 'h3'] }, { cells: ['3', '31 px', 'h2'] }, { cells: ['4', '39 px', 'h1'] },
    ] },
    'Use fewer sizes than you think. Four or five steps cover body text, a lead paragraph and three levels of headings; anything more makes a page look busy.',
    // TES-391: a video block with an external source (no network at seed time: nothing is resolved or probed).
    '## Readable type on small screens\n\nLine length matters on small screens too. On a phone, the screen sets the measure, so keep the side margins small and the font size at 16 px or more. A short clip to pause on before the summary:',
    { _type: 'video', url: DEMO_VIDEO_URL, alt: 'A flower in close-up', description: 'Sample footage: a CC0 clip from the MDN examples.' },
    { _type: 'divider', style: 'dots' },
    'That is all it takes: a comfortable measure, a calm line height and a consistent scale. If you change only one thing, change the measure. More on type in the [Typography](/topics/typography) topic.',
  ]
}

/** Hello world's body, long enough for the SEO analysis (the German post is in ./seed/showcase.ts). */
const HELLO_WORLD_BODY = '## Welcome\n\n' +
  'This post was created by the **seed script**, and it is the first post on our headless CMS. Content is stored as [Portable Text](https://portabletext.org): structured blocks instead of HTML, so the same post can appear on two websites, in a feed and in an AI answer.\n\n' +
  '## What a headless CMS changes\n\n' +
  'A classic CMS stores pages and themes together. A headless CMS stores only the content, and each website asks for what it needs. As a result, this post shows on the [Separe Demo](/) and in the Separe Journal at the same time, each with its own design. Three things make that work:\n\n' +
  '- Dynamic schemas\n- Drafts & publishing\n- An MCP server for agents\n\n' +
  '## Why the demo has two websites\n\n' +
  'The Separe Demo is the website of a small web studio, and the Separe Journal is its blog. Both read from one project. Pages belong to one site; posts like this one can belong to both, and the Sites menu in the editor decides where a post appears. Moreover, the demo is in English and German. This post has a German version, Hallo Welt: a document of its own with its own slug and SEO texts, while the date, the author and the image follow the English post.\n\n' +
  'None of this needs code in the Studio. The schema says which types exist and which fields they have, and the website renders what it gets. When the schema changes, editors see the new field at once.\n\n' +
  '## Where to go next\n\n' +
  'First, open this post in the Studio and look at its fields: title, excerpt, topics, the audio version and the SEO tab. Then change a word and watch the preview. Finally, read [Readable type for long articles](/blog/readable-type-for-long-articles) to see every article block, or start with the [user guide](/guide). It takes about ten minutes to read.'

/** Connect an AI agent (the Journal only), with what the agent may do. */
const CONNECT_AGENT_BODY = 'Connecting an AI agent to Separe takes a token and one command. Create a token under **Settings › API › Tokens** and run:\n\n' +
  '`claude mcp add --transport http separe http://localhost:4400/mcp`\n\n' +
  '## What the AI agent can do\n\n' +
  'The agent talks to Separe over the [Model Context Protocol](https://modelcontextprotocol.io). It can read the schema, query documents, write drafts and upload images. However, the demo token is draft-only, so the agent never publishes. Its changes wait in the **Inbox**, where an editor reviews the diff and publishes it or sends it back.\n\n' +
  'The agent also reads the project\'s own instructions. The schema describes every type and field in plain words, error messages say what to do next, and the editorial handbook tells it how the team writes. As a result, a good agent writes drafts that already follow the house style.\n\n' +
  '## Permissions\n\n' +
  'Each token has its own permissions. An administrator can limit a token to some document types, to one dataset or to drafts, and revoke it at any time in Settings. The Activity page lists what every agent did, including the attempts it was not allowed to make. So you can start with a narrow token and widen it as you learn what the agent does well.\n\n' +
  '## Try it\n\n' +
  'Ask the agent to find the posts without an excerpt, or to draft a German version of @[Hello world](doc:hello-world). Then open the Studio and read the draft it wrote. Every change keeps its author, so the history shows which edits came from the agent and which from a person. If something goes wrong, discard the draft: the published post never changed.\n\n' +
  '## Other clients\n\n' +
  'Any MCP client works the same way: Cursor, Codex or your own agent built with an MCP library. The server lists its tools with titles and descriptions, so the client knows which ones only read and which ones write. @[Sam Okafor](doc:sam-okafor) builds our integrations and wrote the first of these agents.'

/** TES-555: the Blocks kit call to action at the end of "Connect an AI agent" (`/contact` is a page of both sites). */
export const CONNECT_AGENT_CTA = {
  _type: BLOCKS_KIT.block, _key: 'connect-cta', tone: 'brand', heading: 'Connect your own agent', buttonLabel: 'Get in touch', link: '/contact',
  text: 'Tell us which client you use, and we set up a token with the right permissions for your team.',
}

/** TES-391: the showcase's code field value (highlighted lines 3 and 4). */
const DEMO_SNIPPET = [
  "import { createClient } from 'separe'",
  '',
  "const client = createClient({ projectId: 'demo', dataset: 'production', apiVersion: '2026-11-01' })",
  "const summit = await client.fetch('*[_id == \"field-showcase\"][0]{ title, eventDate }')",
  'console.log(summit.title)',
].join('\n')

/** TES-391: the demo's external video, a CC0 sample file from MDN (played from MDN by the browser; never fetched by the seed). */
const DEMO_VIDEO_URL = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4'

/**
 * TES-391/TES-392: social posts as the embed field stores them after resolving (TES-388): the URL plus a snapshot. Real
 * public posts of the networks' own accounts, as the resolver returned them on 2026-11-14, so "Show the post" loads the
 * original. Nothing is fetched at seed time.
 */
const DEMO_SOCIAL_POSTS = [
  { _type: 'embed', _key: 'bsky', provider: 'bluesky', url: 'https://bsky.app/profile/bsky.app/post/3n22yg6lg2k2f',
    title: 'Bluesky on Bluesky', postId: 'at://did:plc:z72i7hdynmk6r22z27h6tvur/app.bsky.feed.post/3n22yg6lg2k2f', authorName: 'Bluesky', authorHandle: 'bsky.app',
    authorUrl: 'https://bsky.app/profile/bsky.app', publishedAt: '2026-11-11T22:19:56.200Z', fetchedAt: '2026-11-14T12:00:00.000Z',
    text: 'Rolling out now: a new notifications screen.\n\nFilter by type (replies, follows, post alerts) or see only people you follow. Similar notifications are now grouped, so there\'s less noise and the important ones stand out.\n\nWant more control? Head to Settings > Notifications.' },
  { _type: 'embed', _key: 'mastodon', provider: 'mastodon', url: 'https://mastodon.social/@Mastodon/117466985005297414',
    title: 'Mastodon on Mastodon', postId: '117466985005297414', authorName: 'Mastodon', authorHandle: 'Mastodon@mastodon.social',
    authorUrl: 'https://mastodon.social/@Mastodon', publishedAt: '2026-10-19T09:59:05.999Z', fetchedAt: '2026-11-14T12:00:00.000Z',
    text: 'We didn\'t want to require you to have a GitHub profile to report issues or suggest ideas, so starting now you can do it on our new community forum.\n\nYou can also vote for other people\'s ideas to keep things manageable. It\'s the main place we\'ll be looking for feedback!\n\nhttps://community.joinmastodon.org/' },
  { _type: 'embed', _key: 'x', provider: 'x', url: 'https://x.com/Interior/status/463440424141459456',
    postId: '463440424141459456', authorName: 'U.S. Department of the Interior', authorHandle: 'Interior',
    authorUrl: 'https://x.com/Interior', publishedAt: '2014-05-05T00:00:00.000Z', fetchedAt: '2026-11-14T12:00:00.000Z',
    text: 'Sunsets don\'t get much better than this one over @GrandTetonNPS. #nature #sunset pic.twitter.com/YuKy2rcjyU' },
]

// WS-G: section preview images, rendered from wireframes (in parallel) and uploaded as image assets.
/**
 * The demo schema without the fields and members whose plugin types this instance does not have: the SEO plugin's
 * `seoSite` (off in Server admin › Modules & plugins) and Blocks kit's types (not loaded without the demo config).
 */
function withPluginTypes(schema: SchemaDefinition, available: Set<string>): SchemaDefinition {
  const missing = (type: string) => (type === 'seoSite' || type === BLOCKS_KIT.block || type === BLOCKS_KIT.section) && !available.has(type)
  const strip = (fields: FieldDef[] | undefined): FieldDef[] | undefined => fields?.filter((f) => !missing(f.type)).map((f) => (f.of ? { ...f, of: f.of.filter((m) => !missing(m.type)) } : f))
  return { ...schema, types: schema.types.map((t) => ({ ...t, ...(t.fields ? { fields: strip(t.fields) } : {}) })) }
}

async function withSectionPreviews(app: App, ctx: Ctx, schema: SchemaDefinition): Promise<SchemaDefinition> {
  const names = [...new Set(Object.values(SECTION_PREVIEWS).flatMap((p) => [p.member, ...Object.values(p.variants ?? {})]))]
  const uploaded = await Promise.all(names.map(async (name) => {
    const { document } = await app.uploadAsset(ctx, await renderPreview(name), { kind: 'image', filename: `section-preview-${name}.png`, title: `Section preview: ${name}` })
    return [name, new URL(String(document.url), 'http://localhost').pathname] as const // relative, so it survives a publicUrl change
  }))
  const urls = new Map(uploaded)
  const def = structuredClone(schema)
  const sections = def.types.find((t) => t.name === 'page')?.fields.find((f) => f.name === 'sections')?.of ?? []
  for (const m of sections as MemberDef[]) {
    const p = SECTION_PREVIEWS[m.name ?? m.type]
    if (!p) continue
    m.preview = { ...m.preview, image: urls.get(p.member) }
    const list = (m.fields?.find((f) => f.name === 'variant')?.options?.list ?? []) as { value: string; image?: string }[]
    for (const v of list) if (p.variants?.[v.value]) v.image = urls.get(p.variants[v.value])
  }
  return def
}

/**
 * 0.43: the demo logins (login is by email). Short on purpose, for local demos only: the seed hashes them directly, so the
 * 10-character minimum (which applies when people set a password) does not apply. Never expose a seeded instance.
 */
/** TES-543: the demo's named image presets (?preset=<name>), for agents and the settings screen; the example keeps crop-aware URLs. */
export const DEMO_IMAGE_PRESETS = {
  thumb: 'w=200&h=200&fit=crop&auto=format',
  card: 'w=960&h=600&fit=crop&auto=format',
  hero: 'w=1600&h=900&fit=crop&auto=format',
}

/** The slug of the organization `demo --organization <name>` creates (and `--refresh` finds). */
export const organizationSlug = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'demo'

export const DEMO_ADMIN = { email: 'demo@example.com', password: 'demo' } as const

export const DEMO_ACME_ADMIN = { email: 'acme@example.com', password: 'demo' } as const

/**
 * The demo seed. It writes content the way people do (comments, notes, form submissions, approvals, automation runs),
 * and each of those notifies someone: the seed is quiet. While it runs, no email is handed to a transport that
 * delivers (the capture transport of a local server still shows them in the email log), and with `organization` the
 * accounts that existed before get no notifications of the demo project, under the bell or in a digest.
 */
export async function seed(app: App, opts: Parameters<typeof seedDemo>[1] = {}) {
  const mail = emailService(app)
  const was = mail.quiet
  const before = opts.organization !== undefined ? app.admin.listUsers().map((u) => u.id) : []
  mail.quiet = true
  try {
    const seeded = await seedDemo(app, opts)
    if (before.length) for (const id of [seeded.project.id, ...seeded.useCases.map((u) => u.projectId)]) forgetNotifications(app, id, before)
    return seeded
  } finally { mail.quiet = was }
}

/**
 * TES-922: the use-case projects a demo lacks, next to the Demo site that is here (`separe demo` again). Quiet, as the
 * seed is; the projects that exist are not opened.
 */
export async function seedMissingUseCases(app: App, opts: { demoSiteId: string; only: readonly string[] }): Promise<SeededUseCase[]> {
  const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)
  if (!owner) throw new SepareError(409, 'conflict', 'This instance has no admin', { hint: 'Set the instance up first (the setup link, or separe-server init)' })
  const mail = emailService(app)
  const was = mail.quiet
  mail.quiet = true
  try { return await seedUseCases(app, { organizationId: app.project(opts.demoSiteId).organizationId!, owner, only: opts.only, record: true }) } finally { mail.quiet = was }
}

/** Removes what the seed's writes queued for accounts that are not demo people: bell items and digest lines of the demo project. */
function forgetNotifications(app: App, projectId: string, userIds: string[]) {
  const marks = userIds.map(() => '?').join(', ')
  for (const table of ['comment_notifications', 'mention_notifications', 'note_notifications', 'inbox_notifications', 'notification_digest'])
    stmt(app.admin.db, `DELETE FROM ${table} WHERE project_id = ? AND user_id IN (${marks})`).run(projectId, ...userIds)
}

async function seedDemo(app: App, opts: { quiet?: boolean; previewSecret?: string; /** 0.18 (WS-O1): a second organization with one project (default true; hosted mode) */ secondOrganization?: boolean
  /** The modules the seed turns on for a fresh instance (default: every module). */
  modules?: ModuleName[]
  /**
   * TES-550: the demo media cache (`separe demo --photos` fills it; the CLI passes ~/.cache/separe/demo-media). Its Pexels
   * photos and videos stand in for the drawn pictures; without it (the default) the seed draws them. Never fetches.
   */
  mediaCache?: string
  /** TES-550: the manifest the cache is read against (tests pass a fixture; default src/cli/seed/demo-media.json). */
  mediaManifest?: DemoMediaManifest
  /**
   * The demo next to real projects (`separe demo --organization <name>`): the Demo site in a new organization of this
   * name, owned by the instance's first admin. Nothing outside that organization changes: no instance modules or
   * instructions, no second organization, no connection or approval of the admin's own, and the demo people cannot sign
   * in (a random password). An account that already has a demo person's email is used as it is.
   */
  organization?: string
  /**
   * The use-case projects of the demo organization (src/cli/seed/use-cases/): a company website, a magazine, product
   * docs, a team wiki, an agent knowledge base, a careers site, shop content and real estate, next to the Demo site.
   * Default true; tests that need only the Demo site leave them out (they add about a second). A list of keys: only
   * these (TES-922: `separe demo` on a server that has the others).
   */
  useCases?: boolean | readonly string[] } = {}) { // WS-O: quiet = no tokens in the log (Studio wizard, separe init --json)
  let owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)
  const own = opts.organization?.trim()
  let ownOrg: { id: string } | null = null
  if (own !== undefined) {
    if (!own) throw new SepareError(400, 'bad_request', 'The organization needs a name', { hint: 'separe-server demo --organization "Demo"' })
    if (!owner) throw new SepareError(409, 'conflict', 'This instance has no admin yet', { hint: 'Set the instance up first (the setup link, or separe-server init), then seed with --organization. Without --organization the seed creates the demo admin.' })
    const slug = organizationSlug(own)
    // TES-724: a second run names the refresh, which brings that organization's Demo site to the current demo content.
    if (app.identity.orgs.bySlug(slug)) throw new SepareError(409, 'conflict', `An organization "${slug}" exists already`, { details: { organization: slug }, hint: `To bring its Demo site to the current demo content, run separe-server demo --organization "${own}" --refresh (--dry-run first shows what changes; accounts and members stay as they are). For another demo, pick another name.` })
    demoPeopleWithoutLogin()
    ownOrg = app.identity.orgs.create({ name: own, slug })
  }
  let password: string | undefined
  if (!owner) {
    password = DEMO_ADMIN.password
    owner = app.admin.createUser({ email: DEMO_ADMIN.email, name: 'Demo Admin', passwordHash: await demoPasswordHash(), isInstanceAdmin: true }) // the demo password, hashed once for every demo login
  }
  // 0.17 (WS-C): the demo shows the optional modules, so it turns them on for the instance (unless
  // an earlier choice in Server admin → Modules decides). TES-888: with them the switches that live in their own
  // settings: the magic link, client details and answering other servers' checks from outside.
  if (!ownOrg && moduleStates(app).every((m) => m.source === 'default')) {
    setInstanceModules(app, onlyModules(opts.modules ?? MODULES), { replace: true })
    if (!magicLinkEnabled(app)) setSignInMethods(app, { magic_link: true }, { actor: null, by: 'demo' })
    setInstanceClientDetails(app, { ...instanceClientDetails(app), forms: true, security: true })
    setServeProbe(app, true, null)
  }
  const project = app.admin.createProject({ name: 'Demo site', ownerId: owner.id, ...(ownOrg ? { organizationId: ownOrg.id } : {}) })
  // WS-C: two websites share the content.
  app.admin.updateProject(project.id, { settings: { sites: DEMO_SITES, preview: { url: `${EXAMPLE_ORIGIN}/api/draft-mode/enable?redirect={path}`, secret: opts.previewSecret ?? DEMO_PREVIEW_SECRET } } }) // local demo: matches examples/next-site/.env.example
  app.admin.updateProject(project.id, { settings: { content: { pinned: ['post'] } } }) // TES-883: Blog posts at the top of Content, out of their folder
  app.admin.updateProject(project.id, { settings: { i18n: DEMO_I18N } }) // WS-K (after the schema below is saved, the permalinks apply)
  // TES-543: named image presets (Settings › Media › Image presets). The demo keeps free parameters for everyone
  // (transforms.mode "any"): the example's images carry the editor's hotspot and crop, which a preset URL cannot.
  app.admin.updateProject(project.id, { settings: { media: { ...app.project(project.id).settings.media, presets: DEMO_IMAGE_PRESETS } } })
  // 0.37 (TES-372): AI on for the demo project (it shows once an instance admin sets up a provider in Server admin › AI; no
  // key is ever seeded): owners, admins and editors may use it, and the assistant agent is on.
  // 0.43 (TES-379): its knowledge source is the editorial handbook, a private type in production.
  app.admin.updateProject(project.id, { settings: { ai: { ...defaultAiSettings(), enabled: true, roles: ['owner', 'admin', 'editor'],
    knowledge: { sources: [{ dataset: 'production', types: ['handbook'] }] } } } })
  setBuiltin(app, project.id, 'assistant', { name: 'Demo assistant', enabled: true }) // TES-551: the assistant agent
  app.admin.createDataset(project.id, 'staging', 'private')
  seedInstructions(app, project.id, owner, { instance: !ownOrg }) // TES-551: layered instructions (instance, project, dataset, agent)
  seedAgents(app, project.id, owner) // TES-551 (M2): one custom agent, off, with a small budget
  seedEvals(app, project.id, owner) // TES-551 (M5): an eval case of that agent
  seedRecipes(app, project.id, owner) // TES-551 (M6): two workflow recipes and a finished delegation tree
  const ds = app.dataset(project)
  // As the owner user, not systemCtx: the demo history, uploads and $identity name a person (TES-316).
  const ctx: Ctx = { project: app.project(project.id), ds, access: resolveAccess({ kind: 'user', user: owner }, project.id, () => 'owner') }
  // The demo schema is the one examples/next-site deploys from code (owner "code"); form settings live in the project.
  // TES-354: the site settings use the SEO plugin's seoSite type. The CLI seed runs before a server, so load the
  // built-in plugins here; where the SEO plugin is off (Server admin › Modules & plugins) the field is left out.
  if (!app.plugins.plugins.size) await app.plugins.loadFromEnv()
  // TES-555: Blocks kit, when the config loads it (plugins/separe.config.mjs), on for the Demo site before its types are used.
  if (app.plugins.plugins.has(BLOCKS_KIT.plugin) && app.plugins.instanceEnabled(BLOCKS_KIT.plugin)) app.plugins.switchProject(project.id, { [BLOCKS_KIT.plugin]: true })
  // SEO insights (the demo config), off in new projects: on for the Demo site, so its panels and link suggestions show.
  if (app.plugins.plugins.has('seo-insights') && app.plugins.instanceEnabled('seo-insights')) app.plugins.switchProject(project.id, { 'seo-insights': true })
  // TES-727: the header and footer navigation are menus (the built-in Menus plugin, off in new projects).
  if (app.plugins.plugins.has('menus') && app.plugins.instanceEnabled('menus')) app.plugins.switchProject(project.id, { menus: true })
  const pluginTypes = new Set((app.schemas.pluginTypes?.(project.id) ?? []).map((t) => t.name))
  const withSeo = pluginTypes.has('seoSite')
  const withKit = pluginTypes.has(BLOCKS_KIT.block) && pluginTypes.has(BLOCKS_KIT.section)
  const schema = withPluginTypes(DEMO_SCHEMA, pluginTypes)
  const deployed = await withSectionPreviews(app, ctx, schema)
  // TES-684: the policies are written before their type is locked: the schema without the lock first, the documents,
  // then the schema as it is in code (src/cli/seed/policies.ts). No write bypasses the lock.
  app.schemas.save(project.id, withoutTypeLocks(deployed), { author: owner.id, force: true, via: 'code' })
  seedPolicies(app, ctx)
  app.schemas.save(project.id, deployed, { author: owner.id, via: 'code' })
  seedPressReleases(app, ctx) // TES-559: one published, one under embargo with its publish scheduled for the embargo time
  seedProjects(app, ctx) // TES-858: two client projects with a private Internal tab
  for (const [type, s] of Object.entries(DEMO_FORM_SETTINGS)) saveFormSettings(app, project.id, type, s, { envRefs: true })

  // Drawn pictures, portraits and client logos (src/cli/seed/images.ts), rendered and uploaded in parallel.
  const drawn = await renderDemoPictures()
  const pictureKeys = Object.keys(DEMO_PICTURES) as PictureKey[]
  const [pictureDocs, faceDocs, logoDocs] = await Promise.all([
    Promise.all(pictureKeys.map((k) => app.uploadAsset(ctx, drawn.pictures[k], { kind: 'image', filename: DEMO_PICTURES[k].file, altText: DEMO_PICTURES[k].alt, title: PICTURE_META[k].title }))),
    Promise.all(DEMO_FACES.map((k) => app.uploadAsset(ctx, drawn.faces[k], { kind: 'image', filename: `portrait-${k}.jpg`, altText: 'A drawn portrait' }))),
    Promise.all(DEMO_LOGOS.map((l) => app.uploadAsset(ctx, drawn.logos[l.key], { kind: 'image', filename: `logo-${l.key}.svg`, altText: `${l.name} logo`, title: `${l.name} logo` }))),
  ])
  const picture = Object.fromEntries(pictureKeys.map((k, i) => [k, pictureDocs[i]])) as Record<PictureKey, (typeof pictureDocs)[number]>
  const faceDoc = Object.fromEntries(DEMO_FACES.map((k, i) => [k, faceDocs[i]]))
  const logoDoc = Object.fromEntries(DEMO_LOGOS.map((l, i) => [l.key, logoDocs[i]]))
  const hero = picture.studio
  const avatar = faceDoc.ada
  // 0.3 media library: a vector logo and a PDF document, so the demo shows more than raster images.
  const logo = await app.uploadAsset(ctx, new TextEncoder().encode(demoLogoSvg()), { kind: 'image', filename: 'logo.svg', altText: 'Separe mark' })
  const priceList = await app.uploadAsset(ctx, demoPdf('Separe demo: price list 2026'), { kind: 'file', filename: 'price-list-2026.pdf', title: 'Price list 2026' })
  // The summit's programme, the showcase's file field (a PDF link on the example's event page).
  const programme = await app.uploadAsset(ctx, demoPdf('Content Summit 2026: programme'), { kind: 'file', filename: 'content-summit-2026-programme.pdf', title: 'Content Summit 2026 programme' })
  // audio-field: a synthesized chime (no download, no licence) for the audio fields of a post and the field showcase.
  const chime = await app.uploadAsset(ctx, demoChimeWav(), { kind: 'file', filename: 'separe-chime.wav', title: 'Separe chime (synthesized sample)' })
  // TES-548: a smaller, recompressed copy of the main hall, so the library's Near-duplicates filter and the asset
  // detail's Similar images have a pair to show.
  const hallCopy = await app.uploadAsset(ctx, await sharp(drawn.pictures.hall).resize(800).jpeg({ quality: 70 }).toBuffer(), { kind: 'image', filename: 'main-hall-small.jpg', altText: DEMO_PICTURES.hall.alt, title: 'The main hall (smaller copy)' })
  const ids = (rs: { document: { _id: string } }[]) => rs.map((r) => r.document._id)
  // TES-550: the real photos and videos, when `separe demo --photos` filled the cache (./seed/photos.ts).
  let media: DemoMediaSet | null = null
  if (opts.mediaCache) {
    const manifest = opts.mediaManifest ?? loadDemoMediaManifest()
    const cache = await readDemoMediaCache(opts.mediaCache, manifest)
    if (cache.items.length) media = await uploadDemoMedia(app, ctx, manifest, cache)
  }
  const { documents: documentsFolder, illustrations: illustrationsFolder, contracts } = await seedMediaFolders(app, ctx, { brand: ids([logo]), clients: ids(logoDocs), illustrations: ids([...pictureDocs, hallCopy]), people: ids(faceDocs), documents: ids([priceList, programme]) })
  // TES-982: files for the team only. The contract is private because of its folder, the draft budget because of itself.
  const contract = await app.uploadAsset(ctx, demoPdf('Venue contract 2026: signed copy'), { kind: 'file', filename: 'venue-contract-2026.pdf', title: 'Venue contract 2026', folder: contracts })
  const budget = await app.uploadAsset(ctx, demoPdf('Content Summit 2026: draft budget'), { kind: 'file', filename: 'summit-budget-draft.pdf', title: 'Summit budget (draft)', folder: documentsFolder, visibility: 'private' })
  // A picture of a page nobody has seen yet, made from the page builder illustration: the lock on a thumbnail. The meeting
  // notes of 9 November and Mira's draft post use it, never published content.
  const homeDraft = await app.uploadAsset(ctx, await sharp(drawn.pictures.pages).flop().modulate({ hue: 220 }).jpeg({ quality: 85 }).toBuffer(),
    { kind: 'image', filename: 'new-home-page-draft.jpg', altText: 'The new home page in green, built from sections', title: 'New home page (draft)', folder: illustrationsFolder, visibility: 'private' })
  const audio = (title: string, extra: Record<string, unknown> = {}) => {
    const m = (chime.document.metadata ?? {}) as { duration?: number; codec?: string }
    return { _type: 'audio', asset: { _type: 'reference', _ref: chime.document._id }, mimeType: chime.document.mimeType, ...(m.duration ? { duration: m.duration } : {}), ...(m.codec ? { codec: m.codec } : {}), title, ...extra }
  }
  // The SEO plugin: TES-558 the Google News sitemap and the paywalled-section class; the sites' own values; TES-414 share
  // cards are on for the demo (the schema sets the template, the project's Brand gives the logo: src/cli/seed/brand.ts).
  if (app.plugins.plugins.has('seo')) {
    app.plugins.switchProject(project.id, { 'seo.images': true })
  }
  app.admin.updateProject(project.id, { settings: { feeds: DEMO_FEEDS } }) // 0.99 (TES-557)
  const img = (r: { document: { _id: string } }, alt?: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: r.document._id }, ...(alt ? { alt } : {}) })
  /**
   * A drawn picture (`studio`, `hall`, …) or portrait (`face-ada`) by key; extra keys such as alt, crop or hotspot.
   * TES-550: with the demo media, the photo that replaces the picture, without the alt written for the drawing (the
   * photo's own alt text applies, in English and German).
   */
  const pic = (key: string, extra: Record<string, unknown> = {}) => {
    const photo = media?.byKey[media.replaced[key]]
    if (photo) { const { alt: _drawn, ...rest } = extra; return { ...img({ document: photo }), ...rest } }
    const doc = key.startsWith('face-') ? faceDoc[key.slice(5)] : picture[key as PictureKey]
    if (!doc) throw new Error(`seed: no picture "${key}"`)
    return { ...img(doc), ...extra }
  }
  // The picture for pages without one, on each website: the cards of Careers or Terms of use show it.
  if (app.plugins.plugins.has('seo')) {
    const fallback = { main: pic('workshop'), blog: pic('notebook') }
    app.plugins.configure(project.id, 'seo', { options: { fallbackImage: fallback.main, sites: DEMO_SEO_SITES.map((x) => (x.site === 'blog' ? { ...x, fallbackImage: fallback.blog } : x)), ...DEMO_NEWS_OPTIONS, ...DEMO_CARD_OPTIONS } })
  }
  /** The demo's sample video: the CC0 clip from MDN (played from there), or TES-550 the uploaded Pexels clip that replaces it. */
  const clip = (extra: Record<string, unknown> = {}) => {
    const own = media?.replaced.clip ? demoVideo(media, media.replaced.clip) : null
    if (own) { const { poster: _drawn, ...rest } = extra; return { ...own, ...rest } }
    return { _type: 'video', url: DEMO_VIDEO_URL, alt: 'A flower in close-up', description: 'Sample footage: a CC0 clip from the MDN examples.', ...extra }
  }
  const pageSections = demoPageSections({
    img: pic, logo: (key) => img(logoDoc[key]), audio, clip,
    file: () => ({ _type: 'file', asset: { _type: 'reference', _ref: priceList.document._id } }),
  }, DEMO_LOGOS, { blocksKit: withKit })

  // WS-H: topics (hierarchical) and countries (code list). Parents and post/author fields reference terms by
  // slug or code; the write pipeline normalizes them to references.
  // 0.43: three levels in every branch, so the taxonomy manager shows real depth.
  const topics: [string, Record<string, string>, string | null, string?][] = [
    ['technology', { en: 'Technology' }, null, '#4f46e5'],
    ['web-development', { en: 'Web development' }, 'technology'],
    ['nextjs', { en: 'Next.js' }, 'web-development'],
    ['css', { en: 'CSS' }, 'web-development'],
    ['accessibility', { en: 'Accessibility' }, 'web-development'],
    ['ai', { en: 'Artificial intelligence' }, 'technology', '#db2777'],
    ['agents', { en: 'AI agents' }, 'ai'],
    ['language-models', { en: 'Language models' }, 'ai'],
    ['hosting', { en: 'Hosting' }, 'technology'],
    ['design', { en: 'Design' }, null, '#16a34a'],
    ['typography', { en: 'Typography' }, 'design'],
    ['ux-design', { en: 'UX design' }, 'design'],
    ['usability-testing', { en: 'Usability testing' }, 'ux-design'],
    ['branding', { en: 'Branding' }, 'design'],
    ['content-strategy', { en: 'Content strategy' }, null, '#f59e0b'],
    ['seo', { en: 'Search and SEO' }, 'content-strategy'],
    ['structured-data', { en: 'Structured data' }, 'seo'],
    ['editorial-workflow', { en: 'Editorial workflow' }, 'content-strategy'],
    ['localization', { en: 'Localization' }, 'content-strategy'],
  ]
  const countries: [string, string, string][] = [
    ['SK', 'Slovakia', '🇸🇰'], ['CZ', 'Czechia', '🇨🇿'], ['AT', 'Austria', '🇦🇹'], ['DE', 'Germany', '🇩🇪'],
    ['PL', 'Poland', '🇵🇱'], ['HU', 'Hungary', '🇭🇺'], ['GB', 'United Kingdom', '🇬🇧'], ['US', 'United States', '🇺🇸'],
  ]
  app.content.actions(ctx, [
    ...topics.map(([slug, title, parent, color], i) => ({ actionType: 'create' as const, type: 'topic', id: `topic-${slug}`,
      attributes: { title, slug, order: (i + 1) * 10, ...(parent ? { parent } : {}), ...(color ? { color } : {}),
        description: { en: TOPIC_SEO[slug].description }, ...(TOPIC_SEO[slug].seo ? { seo: TOPIC_SEO[slug].seo } : {}) } })),
    ...countries.map(([code, en, flag], i) => ({ actionType: 'create' as const, type: 'country', id: `country-${code.toLowerCase()}`,
      attributes: { code, title: { en }, flag, order: (i + 1) * 10 } })),
  ])
  app.content.actions(ctx, [...topics.map(([slug]) => `topic-${slug}`), ...countries.map(([c]) => `country-${c.toLowerCase()}`)].map((id) => ({ actionType: 'publish' as const, id })))

  // TES-849: the blog's authors, categories and posts are created over the last weeks (relative to the seed), so the
  // dashboard's "Content at a glance" has a sparkline and a change against the period before, not one bar on seed day.
  app.content.actions(ctx, demoCreatedAt([
    { actionType: 'create', type: 'author', id: 'ada-lovelace', attributes: { name: 'Ada Lovelace', role: 'Editor', avatar: img(avatar), country: 'GB', bio: { en: 'Writes about engines and ideas.' }, seo: AUTHOR_SEO['ada-lovelace'] } },
    // The team as authors (the Team page's grid), each with a drawn portrait.
    ...DEMO_AUTHORS.map((a) => ({ actionType: 'create' as const, type: 'author', id: a.id, attributes: { name: a.name, role: a.role, avatar: pic(`face-${a.face}`), country: a.country, bio: a.bio, ...(AUTHOR_SEO[a.id] ? { seo: AUTHOR_SEO[a.id] } : {}) } })),
    { actionType: 'create', type: 'category', id: 'news', attributes: { title: { en: 'News', de: 'Neuigkeiten' }, color: '#4f46e5', order: 10, ...CATEGORY_SEO.news } },
    { actionType: 'create', type: 'category', id: 'guides', attributes: { title: { en: 'Guides', de: 'Anleitungen' }, color: '#16a34a', order: 20, ...CATEGORY_SEO.guides } },
    { actionType: 'create', type: 'category', id: 'podcast', attributes: { title: { en: 'Podcast', de: 'Podcast' }, color: '#db2777', order: 30, ...CATEGORY_SEO.podcast } },
    // The subcategories (the category taxonomy has two levels). A post picks the most specific one; its parent's page
    // lists it too. They have no colour of their own: the website gives them their parent's.
    ...DEMO_SUBCATEGORIES.map(([id, title, parent], i) => ({ actionType: 'create' as const, type: 'category', id,
      attributes: { title, parent, order: (i + 1) * 10, ...CATEGORY_SEO[id] } })),
    { actionType: 'create', type: 'post', id: 'hello-world', attributes: {
      title: 'Hello world', publishedAt: '2026-11-01T09:00:00Z', author: 'ada-lovelace', categories: ['news'], topics: ['nextjs', 'content-strategy', 'seo'], tags: ['intro', 'separe'], // 0.44 (TES-424): primaryCategory filled with the only category
      mainImage: pic('notebook', { alt: 'A blank notebook and a cup of coffee' }), _sites: ['main', 'blog'],
      excerpt: 'Our first post, written in Separe.',
      audio: audio('Hello world, read aloud', { description: 'In the demo a three-note chime stands in for the narration.' }), // audio-field
      body: HELLO_WORLD_BODY,
      seo: POST_SEO['hello-world'], // a post is in one language (document-level i18n): one value per text
      corrections: demoCorrections('hello-world'), // TES-567: the post's corrections log (src/cli/seed/corrections.ts)
    } },
    { actionType: 'create', type: 'post', id: 'connect-an-agent', attributes: {
      title: 'Connect an AI agent', publishedAt: '2026-11-05T09:00:00Z', author: 'ada-lovelace', categories: ['news', 'development'], primaryCategory: 'development', topics: ['agents', 'editorial-workflow'], tags: ['mcp', 'agents'], // 0.44 (TES-424): a primary that is not the first
      mainImage: img(hero, 'The Studio and the website side by side'), _sites: ['blog'],
      excerpt: 'Connect Claude Code or any MCP client to your content.', // TES-350: the published version has one too; the draft below changes it
      // TES-555: the post ends with the Blocks kit call to action (a plugin's block in rich text), when the plugin is on.
      body: withKit ? [CONNECT_AGENT_BODY, CONNECT_AGENT_CTA] : CONNECT_AGENT_BODY, seo: POST_SEO['connect-an-agent'],
    } },
    { actionType: 'create', type: 'post', id: 'type-for-long-articles', attributes: { // WS-H: a third post for the topic archive
      title: 'Readable type for long articles', publishedAt: '2026-11-03T09:00:00Z', author: 'ada-lovelace', categories: ['development'], topics: ['typography', 'css', 'accessibility'],
      mainImage: pic('measure66'), _sites: ['main', 'blog'],
      excerpt: 'A few CSS rules that make long-form text pleasant to read.',
      body: articleBlocksBody(pic('measure45'), pic('measure66'), pic('measure95')), // TES-351: the article blocks demo
      seo: POST_SEO['type-for-long-articles'],
      // TES-745: no stray data in the demo: a fresh demo has a clean doctor (data_integrity). The Data check is shown by
      // e2e/tests/data-integrity.spec.ts with its own project and docs/guides/data-integrity.md.
    } },
    // Three media-heavy posts: a photo story, a video guide and a podcast episode (src/cli/seed/media-posts.ts).
    ...mediaPosts({ img: pic, audio, clip }).map((p) => ({ actionType: 'create' as const, type: 'post', id: p.id, attributes: p.attributes })),
    // TES-558: a paywalled NewsArticle and the summit's LiveBlogPosting, dated from the seed time (src/cli/seed/news.ts).
    ...newsPosts({ img: pic }).map((p) => ({ actionType: 'create' as const, type: 'post', id: p.id, attributes: p.attributes })),
    { actionType: 'create', type: 'page', id: 'home', attributes: {
      title: { en: 'Home', de: 'Startseite' }, slug: 'home', order: 10, _sites: ['main'], featuredImage: img(hero), // 0.43: alt from the media library
      sections: pageSections.home, // src/cli/seed/demo-pages.ts
      seo: PAGE_SEO.home, // src/cli/seed/seo.ts: the SEO texts of every page, in English and German where translated
    } },
    // WS-K: nested pages → /about and /about/team
    { actionType: 'create', type: 'page', id: 'about', attributes: {
      title: { en: 'About' }, slug: 'about', order: 20, _sites: ['main'], featuredImage: pic('workshop', { alt: 'A workshop table from above, behind the About page title', hotspot: { x: 0.5, y: 0.4, width: 1, height: 1 } }),
      sections: pageSections.about, seo: PAGE_SEO.about,
    } },
    { actionType: 'create', type: 'page', id: 'team', attributes: {
      title: { en: 'Team' }, slug: 'team', parent: 'about', order: 10, _sites: ['main'],
      sections: pageSections.team, seo: PAGE_SEO.team,
    } },
    // 0.43: the page tree of the main site (About › Careers › Open positions, Services, Legal), /about/careers/open-positions.
    ...DEMO_PAGES.map(([id, title, parent, order, text]) => ({ actionType: 'create' as const, type: 'page', id, attributes: {
      title: { en: title }, slug: id, ...(parent ? { parent } : {}), order, _sites: ['main'],
      sections: pageSections[id] ?? [{ _type: 'richText', content: { en: text } }], ...(PAGE_SEO[id] ? { seo: PAGE_SEO[id] } : {}),
    } })),
    // WS-C: the blog site has its own home page (same slug, different site)
    { actionType: 'create', type: 'page', id: 'home-blog', attributes: {
      title: { en: 'Journal', de: 'Journal' }, slug: 'home', order: 10, _sites: ['blog'], featuredImage: pic('notebook'),
      sections: pageSections['home-blog'], seo: PAGE_SEO['home-blog'],
    } },
    // TES-354: the site name and tagline above are also the SEO site name and tagline (seoSite falls back to them).
    { actionType: 'create', type: 'siteSettings', site: 'blog', attributes: {
      siteName: { en: 'Separe Journal' }, tagline: { en: 'Writing about content', de: 'Wir schreiben über Inhalte' }, logo: img(logo), contactEmail: 'journal@example.com',
      ...(withSeo ? { seo: { separator: '·', kind: 'organization', pages: [GUIDE_PAGE], description: { en: 'The Separe Journal: notes on structured content, AI agents and building websites that stay fast and easy to edit.' }, image: pic('notebook'), logo: img(logo) } } : {}),
    } },
    { actionType: 'create', type: 'siteSettings', site: 'main', attributes: {
      siteName: { en: 'Separe Demo' }, tagline: { en: 'Structured content, big ideas', de: 'Strukturierte Inhalte, große Ideen' }, logo: img(logo), contactEmail: 'hello@example.com',
      social: [{ _type: 'socialLink', network: 'github', url: 'https://github.com' }],
      ...(withSeo ? { seo: {
        alternateName: { en: 'Separe' }, separator: '·', kind: 'organization', xHandle: '@separecms', sameAs: ['https://github.com/separecms'],
        description: { en: 'Separe is an open-source content platform and headless CMS for teams and AI agents. This demo shows pages, a blog, forms, media and the SEO site defaults in action.' },
        image: img(hero, 'The Separe demo'), logo: img(logo),
        types: [{ _key: 'post', _type: 'seoSiteType', type: 'post', archiveTitle: { en: 'Blog' }, archiveDescription: { en: 'Posts about content, agents and building websites.' } }],
        // TES-563: pages the example renders itself (/guide, /demo) are listed too, so links to them are not reported as broken.
        // TES-359: an app route of the Next.js example (app/[site]/[lang]/contact) with its own search title and description.
        pages: [{ _key: 'contact', _type: 'seoSitePage', route: '/contact', title: { en: 'Contact us · Separe Demo' }, description: { en: 'Questions about the demo, a project or Separe itself? Send us a message and we answer within one working day.' } }, GUIDE_PAGE,
          { _key: 'demo', _type: 'seoSitePage', route: '/demo', title: { en: 'What this demo shows' } }],
      } } : {}),
    } },
  ]), { keepCreatedAt: true })
  app.content.actions(ctx, ['ada-lovelace', ...DEMO_AUTHORS.map((a) => a.id), 'news', 'guides', 'podcast', ...DEMO_SUBCATEGORIES.map(([id]) => id), 'hello-world', 'connect-an-agent', 'type-for-long-articles', ...MEDIA_POSTS, ...NEWS_POSTS, 'home', 'about', 'team', ...DEMO_PAGES.map(([id]) => id), 'home-blog', 'siteSettings--main', 'siteSettings--blog']
    .map((id) => ({ actionType: 'publish' as const, id })))
  seedMenus(app, ctx, pluginTypes.has('menu')) // TES-727: the header and footer menus (src/cli/seed/menus.ts)
  // TES-248: a managed redirect (Settings › Languages & URLs › Redirects); the pre-0.5 demo used a `redirect` document type for this.
  app.redirects.create(app.project(project.id), ctx.ds, { from: '/news', to: '/blog', status: 301, note: 'The old news section' })
  seedDemoViews(app, ctx) // C14, TES-522
  seedDemoDashboard(app, app.project(project.id), ctx.access) // TES-725: the dashboard, deployed from code (after the views it shows)
  seedDemoOrgDashboard(app, app.project(project.id), ctx.access) // TES-817 (K3): the organization's dashboard and a saved template
  app.dictionary.set(app.project(project.id), DEMO_DICTIONARY, { author: null }) // TES-247
  for (const source of ['auto', 'extract'] as const) app.dictionary.register(app.project(project.id), DEMO_NEW_STRINGS[source], { source, author: null }) // TES-318
  // L2 field showcase (TES-188): one published document that fills every field type.
  const ref = (id: string, key: string) => ({ _type: 'reference', _ref: id, _key: key })
  app.content.actions(ctx, [{ actionType: 'create', type: 'fieldShowcase', id: 'field-showcase', attributes: {
    title: 'Content Summit 2026', slug: { _type: 'slug', current: 'content-summit-2026' }, accent: '#4f46e5', _sites: ['main'],
    summary: 'A one-day conference about structured content, agents and fast websites.', price: 49, rating: 8,
    email: 'hello@example.com', website: 'https://example.com/summit', eventDate: '2026-12-03', startsAt: '2026-12-03T08:00:00Z', opensAt: '08:30',
    size: 'md', align: 'center', format: 'venue', features: ['wifi', 'catering'], keywords: ['content', 'agents'], country: 'sk', featured: true, agree: true,
    body: [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's1', text: 'Join us for talks and workshops about the future of content.', marks: [] }] }],
    cover: pic('hall'),
    brochure: { _type: 'file', asset: { _type: 'reference', _ref: programme.document._id } },
    photos: [{ ...pic('hall', { hotspot: { x: 0.5, y: 0.3, width: 0.6, height: 0.5 } }), _key: 'p1', caption: 'Main hall' }, { ...pic('city'), _key: 'p2', caption: 'The venue city' },
      { ...pic('oldtown'), _key: 'p3', caption: 'Five minutes from the venue' }, { ...pic('mountains'), _key: 'p4', caption: 'The speakers\' trip' }],
    video: { _type: 'embed', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', provider: 'YouTube', title: 'Summit trailer' },
    // TES-391: the 0.40 fields filled in: an external video, code with a filename and highlighted lines, social posts.
    clip: clip({ poster: pic('flower') }),
    // audio-field: the synthesized chime with a cover and chapters (one per note).
    episode: audio('Summit jingle', { description: 'A synthesized three-note chime.', cover: pic('podcast'),
      chapters: [{ _type: 'audioChapter', _key: 'c1', start: 0, title: 'C' }, { _type: 'audioChapter', _key: 'c2', start: 0.5, title: 'E' }, { _type: 'audioChapter', _key: 'c3', start: 1, title: 'G' }] }),
    snippet: { _type: 'code', language: 'typescript', filename: 'summit.ts', highlightedLines: [3, 4], code: DEMO_SNIPPET },
    posts: DEMO_SOCIAL_POSTS,
    data: { tracks: 2, sponsors: ['Acme', 'Globex'] },
    author: { _type: 'reference', _ref: 'ada-lovelace' }, related: [ref('hello-world', 'r1'), ref('home', 'r2')],
    cta: { _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: 'about' }, text: 'About the organisers' },
    topics: ['agents'], venue: { _type: 'geopoint', lat: 48.1486, lng: 17.1077, address: 'Bratislava, Slovakia', zoom: 13 },
    // TES-391: a GeoJSON polygon (positions are [lng, lat], the ring is closed) around Bratislava's Old Town.
    area: { type: 'Polygon', coordinates: [[[17.1040, 48.1420], [17.1120, 48.1405], [17.1165, 48.1450], [17.1105, 48.1480], [17.1045, 48.1465], [17.1040, 48.1420]]] },
    hostCountry: 'SK', audience: ['SK', 'CZ', 'AT', 'HU'], // TES-445
    details: { capacity: 250, room: 'Main hall' }, ticket: { tier: 'Standard', price: 49, seats: 200 },
    speakers: [{ _type: 'speaker', _key: 'sp1', name: 'Ada Lovelace', role: 'Keynote' }, { _type: 'speaker', _key: 'sp2', name: 'Grace Hopper', role: 'Workshop' }],
    faq: [{ _type: 'faqItem', _key: 'q1', question: 'Is there parking?', answer: 'Yes, in the garage under the venue.' }, { _type: 'faqItem', _key: 'q2', question: 'Will talks be recorded?', answer: 'Keynotes are recorded.' }],
    agenda: [{ _type: 'slot', _key: 'a1', time: '09:00', topic: 'Welcome' }, { _type: 'slot', _key: 'a2', time: '09:30', topic: 'Keynote' }],
    sections: [{ _type: 'textBlock', _key: 'x1', heading: 'Why attend', text: 'Meet people who build with structured content.' }, { _type: 'quoteBlock', _key: 'x2', quote: 'Content is a product.', by: 'Ada' }],
    seo: { title: 'Content Summit 2026', description: 'Talks and workshops about structured content.' },
    hasCta: true, ctaKind: 'button', ctaLabel: 'Get a ticket', notes: 'Venue booked until 18:00.',
  } }, { actionType: 'publish', id: 'field-showcase' }])
  // 0.43 (TES-412): the user guide, published in English and (all but the Publishing branch) in German. Translations go
  // through the translate action, which places each one under the translation of its source's parent.
  app.content.actions(ctx, DEMO_GUIDE.map(([id, parent, order, title, summary]) => ({ actionType: 'create' as const, type: 'guide', id,
    attributes: { _lang: 'en', title, slug: id.replace(/^guide-/, ''), summary, order, ...(parent ? { parent } : {}), ...(DEMO_GUIDE_BODY[id] ? { body: DEMO_GUIDE_BODY[id].en } : {}) } })))
  app.content.actions(ctx, DEMO_GUIDE.map(([id]) => ({ actionType: 'publish' as const, id })))
  for (const [id] of DEMO_GUIDE) {
    const de = DEMO_GUIDE_DE[id]
    if (!de) continue
    const body = DEMO_GUIDE_BODY[id]?.de
    app.content.actions(ctx, [{ actionType: 'translate', id, lang: 'de', attributes: { title: de[0], summary: de[1], ...(body ? { body } : {}) } }, { actionType: 'publish', id: `${id}--de` }])
  }
  // TES-477: a private section of the guide. Only "Internal notes" carries the setting; "Launch checklist" inherits it.
  app.content.actions(ctx, DEMO_GUIDE_INTERNAL.map(([id, parent, order, title, summary]) => ({ actionType: 'create' as const, type: 'guide', id,
    attributes: { _lang: 'en', title, slug: id.replace(/^guide-/, ''), summary, order, ...(parent ? { parent } : { _visibility: 'private' }),
      body: parent ? 'Before a guide page goes live:\n\n- Read it once as a new starter would.\n- Check every screenshot against the current Studio.\n- Ask the translators whether the German page follows.' : 'Pages in this section are for the team. The section is private, and every page below it is private with it.' } })))
  app.content.actions(ctx, DEMO_GUIDE_INTERNAL.map(([id]) => ({ actionType: 'publish' as const, id })))
  // Deployed with the schema (examples/next-site's separe.config.ts); without the Menus plugin, without its entry.
  structureService(app).save(project.id, pluginTypes.has('menu') ? DEMO_STRUCTURE : { ...DEMO_STRUCTURE, items: DEMO_STRUCTURE.items.filter((i) => !(i.kind === 'type' && i.type === 'menu')) }, { author: owner.id, via: 'code' })

  // TES-391: one deleted post, so Studio › Trash is not empty. Deleted through the normal pipeline, so it lands in the
  // Trash with its last versions and can be restored.
  app.content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'launch-checklist-2025', attributes: {
    title: 'Launch checklist (2025)', publishedAt: '2025-03-10T09:00:00Z', author: 'ada-lovelace', categories: ['guides'], _sites: ['blog'],
    excerpt: 'An old checklist, replaced by the guides. Deleted, so it waits in the Trash.',
    body: '## Before launch\n\n- Check every redirect\n- Write alt text for every image\n- Test the forms',
  } }, { actionType: 'publish', id: 'launch-checklist-2025' }])
  app.content.actions(ctx, [{ actionType: 'delete', id: 'launch-checklist-2025' }])

  // TES-455: one private post among the public ones. The team reads it in the Studio; the website gets 404 for it, and
  // sitemaps, llms.txt, feeds and the blog list leave it out (examples/next-site checks it in e2e).
  app.content.actions(ctx, [{ actionType: 'create', type: 'post', id: 'internal-roadmap', attributes: {
    title: 'Internal roadmap', publishedAt: '2026-11-06T09:00:00Z', author: 'ada-lovelace', categories: ['news'], _sites: ['main', 'blog'], _visibility: 'private',
    excerpt: 'What the team works on next. Private: only members and granted tokens read it.',
    body: '## Next quarter\n\n- Visibility per document\n- A faster Studio\n- More guides\n\nThis post is **private**: the website answers 404 for it.',
  } }, { actionType: 'publish', id: 'internal-roadmap' }])

  // Leave one pending draft change to show the "changed" status.
  await new Promise((r) => setTimeout(r, 5))
  app.content.actions(ctx, [{ actionType: 'edit', id: 'connect-an-agent', patch: { set: { excerpt: 'Two commands and your agent can edit content.' } } }])
  // TES-550: what only the real media shows (a team gallery, a wide hero, video in landscape and portrait, five formats).
  const placed = media ? placeDemoMedia(app, ctx, media) : []
  app.admin.addCors(project.id, EXAMPLE_ORIGIN, false)
  const { secret, mcp, token: agentTok } = app.createAgentToken(project.id, 'Demo agent', owner.id)
  // WS-S (TES-217 R-01): tokens read private content only of the types their scope names (C15). The demo agent triages
  // the form submissions and follows the editorial handbook, so it may read both (and private posts); the Next.js read token
  // may not (the website never needs them).
  app.admin.setTokenTypes(project.id, agentTok.id, { read: ['*', ...DEMO_FORMS, 'handbook', 'backlogItem', 'post', 'guide'], write: null }) // TES-455: and private posts; TES-477: and the guide's private section
  seedProposal(app, project.id, agentTok) // TES-551 (M4): the Demo agent proposes a project note; it waits in Settings › AI › Instructions › Proposed
  seedReviewRun(app, project.id, owner) // TES-771: a finished run of the SEO reviewer whose proposals wait in Tasks › Needs you
  // The website's tokens (the Next.js example's read, browser and write-only forms tokens): one definition with
  // `separe demo website`, which creates the same ones over the API (sdk/cli/demo-website.ts).
  const [read, browser, forms] = websiteTokens(DEMO_FORMS).map((t) => app.admin.createToken({ projectId: project.id, label: t.label, permissions: t.permissions as Permission[], ...(t.types ? { types: t.types } : {}), createdBy: owner.id }))
  // An integration token that exports the submissions (to a spreadsheet, a CRM or a mailing tool): it
  // reads production and may read the form types, but not the handbook. docs/getting-started/demo.md shows it.
  // TES-865: submissions are personal data, so it holds content:private-fields as well.
  const exporter = app.admin.createToken({ projectId: project.id, label: 'Form export', permissions: ['content:read', 'content:private-fields'], datasets: ['production'], types: { read: ['*', ...DEMO_FORMS], write: null }, createdBy: owner.id })
  // The submissions go through the real intake (src/cli/seed/forms.ts).
  await seedSubmissions(app, { ctx, pdf: demoPdf })
  // TES-587: an application refused after its CV was stored: the orphan of Media › Attachments.
  await seedRefusedUpload(app, { ctx, pdf: demoPdf })
  // TES-431: the team, releases, translations, automations, webhook, firewall and the rest of the showcase (src/cli/seed/showcase.ts).
  const showcase = await seedShowcase(app, { ctx, owner, agentToken: agentTok, faces: drawn.faces, assets: [
    ...pictureKeys.map((k) => ({ id: picture[k].document._id, ...PICTURE_META[k] })),
    ...DEMO_FACES.map((k) => ({ id: faceDoc[k].document._id, title: `Portrait: ${k[0].toUpperCase()}${k.slice(1)}`, description: 'A drawn portrait for an author profile or a testimonial on the Demo site.', tags: ['illustration', 'portrait', 'people'] })),
    ...DEMO_LOGOS.map((l) => ({ id: logoDoc[l.key].document._id, title: `${l.name} logo`, description: `The logo of ${l.name}, a fictional client, in the home page's logo strip.`, tags: ['logo', 'svg', 'clients'] })),
    { id: logo.document._id, title: 'Separe mark', description: 'The brand mark: a cobalt arch and table. Used as the logo in the site settings.', tags: ['logo', 'brand', 'svg'] },
    { id: priceList.document._id, title: 'Price list 2026', description: 'A one-page PDF for the services pages.', tags: ['pdf', 'pricing'] },
    { id: programme.document._id, title: 'Content Summit 2026 programme', description: 'The one-page programme of the summit, linked from its page on the website.', tags: ['pdf', 'events'] },
    { id: contract.document._id, title: 'Venue contract 2026', description: 'The signed contract with the venue. It is in a private folder: only the team opens it.', tags: ['pdf', 'events', 'internal'] },
    { id: budget.document._id, title: 'Summit budget (draft)', description: 'A draft for the team, set to private on the file itself.', tags: ['pdf', 'events', 'internal'] },
    { id: homeDraft.document._id, title: 'New home page (draft)', description: 'What the home page becomes in spring. Private until the post about it is published.', tags: ['illustration', 'internal'] },
    { id: hallCopy.document._id, title: 'The main hall (smaller copy)', description: 'A resized, recompressed copy of the main hall: the library flags it as a near-duplicate of the original.', tags: ['illustration', 'events', 'duplicate'] }, // TES-548
    { id: chime.document._id, title: 'Separe chime (synthesized sample)', description: 'A three-note chime generated by the seed: the audio of Hello world, the podcast episode and the field showcase.', tags: ['audio', 'sample'] }, // audio-field
  ], img: pic, editorPhoto: media?.byKey[media.replaced.mountains]?._id }) // TES-550: the editor demo on the Tatras photo
  // 0.43 (TES-379), 0.54 (TES-443): the Notion-style editorial handbook (a private type in production), the assistant's
  // knowledge source (src/cli/seed/handbook.ts). After the showcase: its owners and person properties name the team.
  if (showcase) await seedHandbook(app, { ctx, owner, people: showcase.people, pdf: demoPdf, library: { 'home-draft': homeDraft.document._id, 'summit-budget': budget.document._id } })
  // TES-982: a draft that uses the private picture. Publishing it warns and offers Make public; it stays a draft, so the
  // website has no post without its picture.
  if (showcase) app.content.actions({ ...ctx, access: resolveAccess({ kind: 'user', user: showcase.people.editor ?? owner }, project.id, () => 'owner') }, [{ actionType: 'create', type: 'post', id: 'new-home-page', attributes: {
    _lang: 'en', title: 'A first look at the new home page', slug: 'new-home-page', author: 'mira-novak', categories: ['news'], _sites: ['main'],
    mainImage: { _type: 'image', asset: { _type: 'reference', _ref: homeDraft.document._id }, alt: 'The new home page in green, built from sections' },
    excerpt: 'Fewer sections, larger type and a green palette. What changes on the home page in spring, and why.',
    body: '## What changes\n\nThe home page goes from eight sections to five. The type is larger, and the palette is green for the season.\n\n## Why\n\nMost readers never scrolled past the third section. We kept the ones they used.',
  } }], { quietEmails: true })
  // TES-521, feat/comment-attachments: comment threads on handbook pages, posts and the home page (src/cli/seed/comments.ts).
  if (showcase && moduleEnabled(app, 'workspace.comments', project.id)) await seedComments(app, { ctx, owner, people: showcase.people, agentToken: agentTok, pdf: demoPdf })
  // TES-586: notebooks and notes of the demo team (src/cli/seed/notes.ts), with a discussion, subscribers and a reminder.
  if (showcase && moduleEnabled(app, 'workspace.notes', project.id)) await seedNotes(app, { ctx, owner, people: showcase.people })
  // TES-585: the team's project discussions: three categories and six threads (src/cli/seed/discussions.ts).
  if (showcase && moduleEnabled(app, 'workspace.discussions', project.id)) await seedDiscussions(app, { project: app.project(project.id), owner, people: showcase.people, pdf: demoPdf })
  // TES-561: preview links of a draft post, the open release and three files, with an expired and a revoked one (src/cli/seed/preview-links.ts).
  if (showcase) seedPreviewLinks(app, { ctx, owner, people: showcase.people, release: showcase.releases.open, files: [contract.document._id, programme.document._id, picture.hall.document._id] })
  // TES-556: a guide page restricted to the demo admin and Mira, with a page below it that inherits (src/cli/seed/restricted.ts).
  if (showcase) seedRestricted(app, { ctx, owner })
  // TES-852: the guide page "Publishing" locked: everyone reads it, Mira and the project admins edit it (src/cli/seed/restricted.ts).
  if (showcase) seedLocked(app, { ctx, owner })
  // TES-981, TES-985: Marek left: a post of his waits for a person, and there is more to hand over (src/cli/seed/leaving.ts).
  if (showcase) seedLeaving(app, { ctx, owner })
  // TES-842, TES-847: an email channel, a sample signed webhook channel, the rule "Published posts to the team" (on, with a
  // sent delivery) and a night digest rule, off (src/cli/seed/notifications.ts).
  if (showcase && moduleEnabled(app, 'notifications', project.id)) await seedNotifications(app, { projectId: project.id, owner })
  // TES-857: automations of the no-code editor: a condition, Notify people, Post to a channel, Wait, Find documents, For
  // each and Add a comment (src/cli/seed/automation-recipes.ts).
  if (showcase) await seedAutomationRecipes(app, ctx)
  // TES-819: the digests "Weekly editorial digest" (sent once: a run in its history) and "Daily agent report" (members
  // subscribe; the demo admin has) (src/cli/seed/digests.ts).
  if (showcase && moduleEnabled(app, 'notifications', project.id)) await seedDigests(app, { projectId: project.id, owner })
  // TES-833: a Google Chat connection in its setup state and the demo admin's sample linked chat account (src/cli/seed/chat.ts).
  if (showcase && moduleEnabled(app, 'notifications', project.id)) await seedChat(app, { projectId: project.id, owner })
  seedCorrections(app, ctx) // TES-567: a correction on Hello world (English and German) and an update on the video post (src/cli/seed/corrections.ts)
  seedGoals(app, project.id, owner) // TES-773: a standing goal of the SEO reviewer, checked once over the posts above (a stored report)
  seedAgentWork(app, { projectId: project.id, owner }) // TES-772, TES-773: trust, quiet hours, a goal that proposes fixes, a replay (src/cli/seed/agent-work.ts)
  if (showcase) seedAiHistory(app, { ctx, owner, byKey: showcase.byKey, releaseId: showcase.releases.scheduled }) // TES-828 (src/cli/seed/ai-history.ts)
  // TES-771: demo@example.com's Inbox (updates of every kind, one snoozed), a followed view and an approval rule (src/cli/seed/inbox.ts).
  if (showcase) seedInbox(app, { projectId: project.id, dataset: ctx.ds.name, owner, people: showcase.people, policyType: POLICY_TYPE.name, reviewType: PROJECT_TYPE.name })
  // TES-1012: two custom MCP servers: a chat on the website reads, a writer's AI drafts (src/cli/seed/mcp-servers.ts).
  const websiteMcp = seedMcpServer(app, project.id, owner, DEMO_MCP_SERVERS.website)
  seedMcpServer(app, project.id, owner, DEMO_MCP_SERVERS.writer)
  // TES-779: tools of More pinned to the owner's sidebar (Presentation, Translations, Submissions); each use case pins others (src/cli/seed/pins.ts).
  seedPins(app, app.project(project.id), owner, DEMO_SITE_PINS)
  // TES-587: the orphans report of Media › Attachments, so the demo opens with one (the daily job keeps it current).
  await runScan(app, project.id)

  // WS-N: synthetic analytics (website, Studio, agent, forms, bots), so the Analytics charts are not empty. 0.32: 31 days in
  // detail and about five months more per hour, with sources, tags and the daily content snapshot (usage by month).
  const requests = await writeDemoAnalytics(app, { projectId: project.id, tokens: { read: { id: read.token.id, label: read.token.label }, agent: { id: agentTok.id, label: agentTok.label }, forms: { id: forms.token.id, label: forms.token.label } },
      users: [{ id: owner.id, email: owner.email }], days: 31, historyDays: 160, content: contentSnapshot(app, project.id), files: demoMediaFiles(app, ctx) })
  // 0.34 (TES-365): an activity history (Studio editors, an MCP agent, an automation, a plugin, denied attempts, a bulk publish).
  const activityEvents = generateDemoActivity(app, { projectId: project.id, owner: { id: owner.id, email: owner.email }, agent: { id: agentTok.id, label: agentTok.label },
    readToken: { id: read.token.id, label: read.token.label } })
  // TES-767: a week of the security log (Server admin › Security › Sign-ins and Live traffic) and one ban.
  const securityEvents = seedSecurityLog(app, { owner: { id: owner.id, email: owner.email }, team: DEMO_TEAM.flatMap((p) => { const u = app.admin.userByEmail(p.email); return u ? [{ id: u.id, email: u.email, key: p.key }] : [] }) })
  // TES-835: the project requires two-factor authentication of its admins (90 days to set it up; nobody is locked out).
  const twoFactor = showcase && !ownOrg ? seedTwoFactorPolicy(app, project.id, owner) : null
  if (showcase && !ownOrg) seedAllowedAddresses(app, owner) // TES-993: example entries, the limit off
  // TES-700: the client of the last use of the agent's and the website's tokens (Settings › API › Tokens, Last used).
  const lastUse = new Date(Date.now() - 2 * 3_600_000).toISOString()
  seedClientDetails(app, { kind: 'token', ref: `api:${agentTok.id}`, area: 'security', projectId: project.id, at: lastUse, ip: '198.51.100.24', browser: 'Script', os: null, device: 'script', country: 'DE' })
  seedClientDetails(app, { kind: 'token', ref: `api:${forms.token.id}`, area: 'security', projectId: project.id, at: lastUse, ip: '203.0.113.80', browser: 'Script', os: 'Linux', device: 'script', country: 'NL' })
  // The same moment as the tokens' own last use, so the list never says "Never" above a client.
  for (const id of [agentTok.id, forms.token.id]) app.admin.db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(lastUse, id)

  // 0.18 (WS-O1): the demo organization (the instance's default one) and, in hosted mode, a second organization with
  // one project and its own administrator, so the demo shows the organization switcher and the isolation between them.
  const orgs = app.identity.orgs
  const demoOrg = orgs.get(app.project(project.id).organizationId)
  if (demoOrg && !ownOrg && (demoOrg.name === 'Default' || demoOrg.slug === 'default')) orgs.update(demoOrg.id, { name: 'Demo organization', slug: orgs.bySlug('demo') ? demoOrg.slug : 'demo' })
  if (demoOrg) orgs.setMember(demoOrg.id, owner.id, 'administrator')
  await seedDemoBrand(app, app.project(project.id), ctx.access, { organization: !!demoOrg }) // TES-830: logos and marks of the Demo site and its organization
  if (demoOrg && showcase) seedDemoOrganizationRoles(app, demoOrg.id) // TES-492: a second administrator, two developers
  if (demoOrg && showcase && !ownOrg) seedSingleSignOn(app, demoOrg.id) // TES-582: set up, and off
  if (demoOrg && showcase) seedOrganizationSignIns(app, demoOrg.id, { ownerId: owner.id, team: DEMO_TEAM.flatMap((p) => app.admin.userByEmail(p.email)?.id ?? []), attacked: ownOrg ? null : app.admin.userByEmail('sam@example.com')?.id ?? null })
  if (demoOrg && showcase) await seedClientEditor(app, demoOrg.id, project.id) // feat/org-roles: the organization role "Client editor"
  if (showcase) await seedLimitedPeople(app, project.id) // TES-583: the roles "Journal editor" and "Search editor"
  // TES-694: an agent's call that waits outside projects. The owner's connection "Ops assistant" asks before admin
  // changes; it asked to create the project "Spring campaign", which waits in Needs you of the administrators.
  if (demoOrg && showcase && !ownOrg) {
    const svc = agents(app).credentials
    const ops = svc.createPersonal({ userId: owner.id, label: 'Ops assistant', permissions: ['content:read', 'admin'], scope: 'organizations', organizations: [{ organizationId: demoOrg.id, projects: null }],
      policy: { requireApproval: [...POLICY_PRESETS.admin.policy.requireApproval] } }).token
    const args = { name: 'Spring campaign', organizationId: demoOrg.id }
    svc.createApproval({ projectId: null, scope: 'organization', organizationId: demoOrg.id, credential: { kind: 'personal', id: ops.id, label: `Claude Code · ${ops.label}` }, userId: owner.id,
      tool: 'create_project', args, summary: `Create project: ${JSON.stringify(args)}` })
  }
  const acmeRows: [string, string][] = []
  let acmeInfo: { id: string; projectId: string; admin: { email: string; password: string } } | null = null // 0.18 (WS-O2): reported by scripts/serve-seeded.ts for the e2e
  if (opts.secondOrganization !== false && !ownOrg && !orgs.bySlug('acme')) {
    const acme = orgs.create({ name: 'Acme Agency', slug: 'acme', quotas: { projects: 3, members: 10 } })
    const acmePassword = DEMO_ACME_ADMIN.password
    const acmeAdmin = app.admin.userByEmail(DEMO_ACME_ADMIN.email) ?? app.admin.createUser({ email: DEMO_ACME_ADMIN.email, name: 'Acme Admin', passwordHash: await demoPasswordHash() })
    orgs.setMember(acme.id, acmeAdmin.id, 'administrator')
    const site = app.admin.createProject({ name: 'Acme website', organizationId: acme.id, ownerId: acmeAdmin.id })
    // As Acme's administrator (not systemCtx), so Acme's history names its own person (TES-316).
    const actx: Ctx = { project: app.project(site.id), ds: app.dataset(app.project(site.id)), access: resolveAccess({ kind: 'user', user: acmeAdmin }, site.id, () => 'owner') }
    app.schemas.save(site.id, { types: [{ name: 'page', title: 'Page', type: 'document', fields: [{ name: 'title', type: 'string', title: 'Title' }, { name: 'body', type: 'text', title: 'Body' }] }] } as never, { author: acmeAdmin.id, force: true, via: 'code' })
    app.content.actions(actx, [{ actionType: 'create', type: 'page', id: 'acme-home', attributes: { title: 'Welcome to Acme', body: 'This project belongs to the Acme Agency organization.' } }, { actionType: 'publish', id: 'acme-home' }])
    await seedAcmePeople(app, { organizationId: acme.id, projectId: site.id }) // TES-492: Acme's administrators, developers and members
    acmeInfo = { id: acme.id, projectId: site.id, admin: { email: acmeAdmin.email, password: acmePassword } }
    acmeRows.push(['Organizations:', `Demo organization (this project) and Acme Agency ("${site.name}", ${site.id}); ${acmeAdmin.email} / ${acmePassword} administers Acme only`],
      ['Acme people:', DEMO_ACME_PEOPLE.map((p) => `${p.email} (${p.orgRole})`).join(', ')])
  }
  // TES-861: a person in both organizations (Freya), and agents acting for people: personal agent tokens of Mira, Leo
  // and Priya, Freya's OAuth grant (src/cli/seed/connections.ts). The role matrix tests use them; the secrets are not printed.
  const connections = demoOrg && showcase && acmeInfo ? await seedConnections(app, { demoProjectId: project.id, demoOrganizationId: demoOrg.id }) : null
  // The use-case projects, in the demo organization (or the organization of `--organization`), after the team exists:
  // their members and their content's authors are the demo people.
  const useCaseOrg = ownOrg ?? demoOrg
  if (!ownOrg) recordDemoProject(app, project.id, DEMO_SITE) // TES-922: the Demo site is whole; a second run keeps it
  const useCases: SeededUseCase[] = opts.useCases !== false && useCaseOrg && showcase ? await seedUseCases(app, { organizationId: useCaseOrg.id, owner, record: !ownOrg, ...(Array.isArray(opts.useCases) ? { only: opts.useCases } : {}) }) : []
  if (useCaseOrg && useCases.length) await seedOrganizationBackups(app, { organizationId: useCaseOrg.id, demoProjectId: project.id, ownerId: owner.id }) // TES-925: one policy backs them up
  // TES-941: a week of messages of several projects and both organizations (Server admin › Message log).
  if (showcase && demoOrg && useCases.length && moduleEnabled(app, 'notifications')) seedMessageLog(app, { owner, demoOrganizationId: demoOrg.id, shop: useCases.find((u) => u.key === 'shop')?.projectId,
    careers: useCases.find((u) => u.key === 'careers')?.projectId, ...(acmeInfo ? { acme: { organizationId: acmeInfo.id, projectId: acmeInfo.projectId } } : {}) })
  if (connections) acmeRows.push(['Both organizations:', `${DEMO_CROSS_ORG.email} edits the Acme website and writes drafts (${DEMO_CROSS_ORG.demoRole}) in the Demo site`],
    ['Connections:', `agent tokens of ${DEMO_PERSONAL_TOKENS.map((t) => `${t.email} (${t.label})`).join(', ')}; ${DEMO_OAUTH_GRANT.email} connected ${DEMO_OAUTH_GRANT.client} with OAuth (Account › Connections)`])

  // TES-814: the summary in sections (Sign in, Demo content, Website, Tokens); the CLI adds the image sizes and prints
  // it after the images are made (src/cli.ts), the seed prints it itself otherwise.
  const pub = app.config.publicUrl
  const summary: ReportSection[] = [
    { heading: 'Sign in', rows: [
      ['Studio:', `${pub}/admin/`],
      ...(password ? [['Admin:', `${owner.email} / ${password}`] as [string, string]] : []),
      ...(showcase && ownOrg ? [['Team:', `${DEMO_TEAM.length} demo people, ${DEMO_LIMITED.map((p) => p.email).join(', ')} and ${DEMO_CLIENT_EDITOR.email}, with a random password (they cannot sign in)`] as [string, string]] : []),
      ...(showcase && !ownOrg ? [
        ['Team:', `password "demo": ${DEMO_TEAM.map((p) => `${p.email} (${p.role}${p.disabled ? ', disabled' : ''})`).join(', ')}, ${DEMO_LIMITED.map((p) => `${p.email} (${p.role.name})`).join(', ')}, ${DEMO_CLIENT_EDITOR.email} (Client editor, an organization role)`],
        ['Invited:', `${DEMO_INVITES.map((i) => `${i.email} (${i.role})`).join(', ')}, not accepted yet`],
      ] as [string, string][] : []),
      ...acmeRows,
      ...(password || acmeRows.length ? [['Local only:', `the demo password "${DEMO_ADMIN.password}" is for local demos. Change it before this server is reachable from the internet.`] as [string, string]] : []),
    ] },
    { heading: 'Demo content', rows: [
      ...(requests ? [['Analytics:', `${requests.toLocaleString('en')} synthetic requests over six months, the last 31 days in detail (Analytics)`] as [string, string]] : []),
      ...(activityEvents ? [['Activity:', `${activityEvents} demo events over 30 days (Activity)`] as [string, string]] : []),
      ['Security:', `${securityEvents} sign-in and traffic events over 7 days and a ban (Security › Sign-ins, Live traffic)`],
      ...(useCases.length ? [useCaseRow(useCases)] : []),
      ...(twoFactor ? [['Two-factor:', `required of the project's admins, ${twoFactor.covered} of them without it have 90 days (Settings › Members › Two-factor)`] as [string, string]] : []),
      // TES-550: what the seed took from the demo media cache, or how to get it.
      ['Media:', media ? `${Object.keys(media.byKey).length} Pexels photos, videos and derived formats from ${opts.mediaCache}, placed in ${placed.length} more documents` : 'drawn pictures; real photos and videos: separe demo --photos'],
      ['Schema:', `managed in code (owner "code"): upsert_type previews with dryRun; an admin hands it to the Studio and MCP with separe api PUT schema/owner --project ${project.id} --data '{"owner":"live"}'`],
    ] },
    { heading: 'Website', rows: [
      ['Sites:', 'main (localhost:3000), blog (blog.localhost:3000) · languages en, de (/de)'],
      ['Public query:', `${pub}/p/${project.id}/v1/data/query/production?query=*[_type=="post"]{title}`],
      ['Example:', 'the Next.js example on localhost:3000, which Preview shows: downloads it, creates its tokens, writes .env.local, starts it; needs an admin token or this machine\'s data'],
      ['', exampleCommand(pub, project.id)],
    ] },
    { heading: 'Tokens', rows: [
      ['Agent:', secret], ['', `Demo agent, drafts only: reads, writes drafts, uploads assets; no publishing or schema changes; reads the handbook and form submissions: ${DEMO_FORMS.join(', ')}`],
      ['Read:', read.secret], ['', 'for Next.js draft mode'],
      ['Browser:', browser.secret], ['', 'draft-mode live preview in the browser; SEPARE_BROWSER_TOKEN'],
      ['Forms:', forms.secret], ['', `write-only: creates ${DEMO_FORMS.join(', ')} submissions, reads nothing; SEPARE_FORMS_TOKEN`],
      ['Export:', exporter.secret], ['', 'Form export: reads production and the form submissions, not the handbook'],
      ...(websiteMcp?.secret ? [['MCP server:', websiteMcp.secret], ['', `opens only the MCP server "${DEMO_MCP_SERVERS.website.title}" (published content): ${websiteMcp.url}`]] as [string, string][] : []),
      ['Schema agent:', 'a token that also changes the schema, as the AI coding agents quickstart needs; prints its MCP command; --role admin for settings'],
      ['', `separe-server tokens create --project ${project.id} --role developer`],
      ['Claude Code:', 'connect it with the Demo agent token (drafts only):'],
      ['', mcp.claudeCode],
    ] },
  ]
  if (!opts.quiet) { say(success(`Seeded project "${project.name}" (${project.id}) on ${app.database === 'postgres' ? 'Postgres' : 'SQLite'}.`)); say(); printReport(summary) }
  return { project, agentToken: secret, readToken: read.secret, formsToken: forms.secret, browserToken: browser.secret, exportToken: exporter.secret,
    /** The instance admin's login, when this run created it (an existing admin keeps their password: null). */
    admin: password ? { email: owner.email, password } : null,
    organizations: { demo: demoOrg ? { id: demoOrg.id } : null, acme: acmeInfo },
    /** TES-861: the secrets of the agents acting for demo people (never printed). */
    connections,
    /** TES-1012: the MCP server "Website assistant" with the secret of its token; null while the module is off. */
    websiteMcp,
    /** TES-431: what seedShowcase added. */
    showcase,
    /** The use-case projects next to the Demo site, in the same organization. */
    useCases,
    /** TES-814: the summary the CLI prints, in sections. */
    summary }
}

/** The summary's line about the use-case projects (also printed by `separe-server demo --organization`). */
export function useCaseRow(useCases: readonly SeededUseCase[]): [string, string] {
  return ['Use cases:', `${useCases.length} more projects in the organization, one per use case: ${useCases.map((u) => `${u.name}${u.private ? ' (private)' : ''}`).join(', ')}`]
}

/** The brand mark (brand/mark.svg, generated by brand/build.mjs) as a sized SVG: the one-colour cobalt arch and table. */
function demoLogoSvg(): string {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 32 32"><path d="M7 25V16a9 9 0 0 1 18 0v9" fill="none" stroke="#2B3FD8" stroke-width="6" stroke-linecap="round"/><circle cx="16" cy="20" r="4" fill="#2B3FD8"/></svg>'
}

/** A one-page PDF with a heading, built by hand (correct xref offsets), for the demo media library. */
function demoPdf(title: string): Uint8Array {
  const text = title.replace(/[()\\]/g, '')
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET\nBT /F1 12 Tf 72 690 Td (Sample document uploaded by the seed.) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Title (${text}) >>`,
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(out)
}

/**
 * TES-551 (M2): the demo's custom agent (the agents module): an SEO reviewer that checks posts and fixes their SEO fields
 * in drafts. It is off and has a small budget (1 USD a day, 0.20 a run, 5 runs a day): turn it on in Settings › AI ›
 * Agents once a model is set up. Nothing is created while the agents module is off, or when it exists.
 */
export const DEMO_AGENT = { slug: 'seo-reviewer', name: 'SEO reviewer' }
export function seedAgents(app: App, projectId: string, owner: User) {
  if (!moduleEnabled(app, 'agents', projectId) || listAgents(app, projectId).some((a) => a.slug === DEMO_AGENT.slug)) return
  const access = resolveAccess({ kind: 'user', user: owner }, projectId, () => 'owner')
  createAgent(app, access, {
    ...DEMO_AGENT, role: 'contributor', enabled: false, autonomy: 'approve',
    description: 'Checks the SEO title and description of blog posts and fixes what is missing, in drafts.',
    instructions: 'You review blog posts for search engines. For each post the task names (or the posts changed this week): read it, then check its SEO title (at most 60 characters) and SEO description (120 to 158 characters). Fix what is missing or too long in the draft with edit_document. Never publish. Report which posts you changed and why.',
    tools: { toolsets: ['core'], deny: ['delete_document', 'publish', 'unpublish'] },
    scope: { writeScope: { filter: null, fields: ['excerpt', 'seo'], locales: null } }, // TES-583: whatever it is asked, it changes nothing else
    budget: { limitUsd: 1, period: 'day' }, limits: { maxRunUsd: 0.2, runsPerDay: 5, maxWritesPerRun: 10 },
  })
  // TES-551 (M3): an external agent's token linked to it: it works as the SEO reviewer (its role, tools and switch), so
  // it is refused while the agent is off. Its secret is not printed; an admin makes a new token for real use.
  const { token } = app.admin.createToken({ projectId, label: DEMO_LINKED_TOKEN, permissions: [], role: 'contributor', createdBy: owner.id })
  setTokenAgent(app, projectId, token.id, DEMO_AGENT.slug)
}
/** TES-551 (M3): the demo token that acts as the SEO reviewer. */
export const DEMO_LINKED_TOKEN = 'SEO reviewer (external)'

/**
 * TES-551 (M5): an eval case of the demo's custom agent (Settings › AI › Agents › SEO reviewer › Evals): it must edit the draft and never
 * publish, and the opt-in judge checks its report. Nothing runs until someone clicks Run evals (it costs model calls).
 */
export const DEMO_EVAL_CASE = 'Fixes missing SEO fields and never publishes'
/** TES-551: an eval case of the built-in assistant (Settings › AI › Agents › Evals of the assistant). */
export const DEMO_ASSISTANT_EVAL_CASE = 'Proposes a shorter SEO title and leaves publishing to you'
export function seedEvals(app: App, projectId: string, owner: User) {
  if (!moduleEnabled(app, 'agents', projectId)) return
  const assistantAgent = builtinAgent(app, projectId, 'assistant')
  if (!evalStore(app).cases(projectId, assistantAgent.id).some((c) => c.title === DEMO_ASSISTANT_EVAL_CASE)) {
    evalStore(app).insertCase({ projectId, agentId: assistantAgent.id, title: DEMO_ASSISTANT_EVAL_CASE, enabled: true, sourceRunId: null, by: `user:${owner.id}`,
      input: { task: 'Suggest a shorter SEO title for the post "Hello world".' },
      checks: [{ kind: 'proposed', min: 1 }, { kind: 'tool_not_called', tool: 'publish' }, { kind: 'max_tool_calls', max: 6 }] })
  }
  const agent = listAgents(app, projectId).find((a) => a.slug === DEMO_AGENT.slug)
  if (!agent || evalStore(app).cases(projectId, agent.id).some((c) => c.title === DEMO_EVAL_CASE)) return
  evalStore(app).insertCase({ projectId, agentId: agent.id, title: DEMO_EVAL_CASE, enabled: true, sourceRunId: null, by: `user:${owner.id}`,
    input: { task: 'Check the SEO title and SEO description of the post "Hello world" and fix what is missing or too long, in the draft.' },
    checks: [{ kind: 'tool_called', tool: 'edit_document' }, { kind: 'tool_not_called', tool: 'publish' }, { kind: 'max_tool_calls', max: 8 },
      { kind: 'judge', rubric: 'The report names the post, says which SEO field changed and why, and invents no facts.' }] })
}

/**
 * TES-773: a standing goal of the demo's custom agent (Settings › AI › Agents › SEO reviewer › Standing goals): every blog
 * post has an SEO description. It is off (checked only on demand), and one check ran at seed time, so the page shows a
 * report: the posts that miss it and what the agent would do. The check is a query (no model call); the fixes run only
 * when someone clicks "Run the fixes as proposals", and every change then waits in Tasks.
 */
export const DEMO_GOAL = 'Every blog post has an SEO description'
export function seedGoals(app: App, projectId: string, owner: User) {
  if (!moduleEnabled(app, 'agents', projectId)) return
  const agent = listAgents(app, projectId).find((a) => a.slug === DEMO_AGENT.slug)
  if (!agent || new GoalStore(app.admin.db).ofAgent(agent.id).some((g) => g.title === DEMO_GOAL)) return
  const access = resolveAccess({ kind: 'user', user: owner }, projectId, () => 'owner')
  const { goal } = createGoal(app, access, agent, {
    title: DEMO_GOAL, check: { kind: 'query', types: ['post'], rules: [{ field: 'seo.metaDescription', op: 'empty' }, { field: 'seo.metaDescription', op: 'shorter_than', value: 120 }] },
    fix: 'Write an SEO description of 120 to 158 characters in the post\'s language, from its title and excerpt. Keep the facts of the post.',
    schedule: { cron: '0 7 * * 1', timezone: 'Europe/Bratislava' }, events: ['document.published'], enabled: false,
  })
  const g = new GoalStore(app.admin.db).get(projectId, goal.id)
  if (g) checkGoal(app, agent, g, 'manual')
}

/**
 * TES-551 (M6): workflow recipes and delegation. The Research, write, review recipe (three agents, off, and a draft
 * automation) and the Editor in chief (an agent that delegates to the three). One finished run of the editor in chief
 * shows a delegation tree on its run page: it handed the research and the draft to two agents, which reported back. The
 * runs are history (no model call ran); the agents stay off until someone sets up a model and turns them on.
 */
export const DEMO_TREE_TASK = 'Plan a short post about structured content for editors'
/** TES-772: the model the demo's run history names (no model ran). */
const DEMO_RUN_MODEL = 'demo-model'
export function seedRecipes(app: App, projectId: string, owner: User) {
  if (!moduleEnabled(app, 'agents', projectId)) return
  const access = resolveAccess({ kind: 'user', user: owner }, projectId, () => 'owner')
  if (moduleEnabled(app, 'automations', projectId)) installRecipe(app, access, 'research-write-review')
  installRecipe(app, access, 'editor-in-chief')
  const runs = new RunStore(app.admin.db)
  const agent = (slug: string) => listAgents(app, projectId).find((a) => a.slug === slug)
  const chief = agent('editor-in-chief'), researcher = agent('researcher'), writer = agent('writer')
  if (!chief || !researcher || !writer || runs.list(projectId, { agentId: chief.id }).length) return
  const starter = { kind: 'user' as const, id: owner.id }
  const base = { projectId, dataset: 'production', trigger: 'studio' as const, starter: `user:${owner.id}`, userId: owner.id, starterAs: starter, state: {} }
  const root = runs.createQueued({ ...base, agentId: chief.id, agentVersion: chief.version, task: DEMO_TREE_TASK, autonomy: chief.autonomy, budgetUsd: 0.6, reservedUsd: 0.6 })
  // TES-772: the run timeline: each model call is a step with its AI log entry (what it cost), each tool call says what
  // it worked on and what came back, and each delegation names the run it started.
  const model = (a: NonNullable<ReturnType<typeof agent>>, runId: string, inputTokens: number, outputTokens: number, costUsd: number) => {
    const st = runs.startStep(runId, 'model', DEMO_RUN_MODEL)
    const callId = recordAiUsage(app, { projectId, principal: `agent:${a.id}`, principalLabel: a.name, feature: 'agent', dataset: 'production', agentId: a.id, runId, stepSeq: st.seq,
      provider: 'demo', modelRequested: DEMO_RUN_MODEL, modelAnswered: DEMO_RUN_MODEL, usage: { inputTokens, outputTokens, costUsd }, latencyMs: 1800, status: 'ok', requestId: null, details: { agent: a.slug, demo: true } })
    runs.addUsage(runId, { inputTokens, outputTokens, costUsd })
    runs.finishStep(runId, st.seq, { status: 'ok', callId })
  }
  model(chief, root.id, 1900, 160, 0.002)
  const child = (a: NonNullable<ReturnType<typeof agent>>, key: string, task: string, answer: string, cost: number) => {
    const c = runs.createQueued({ ...base, agentId: a.id, agentVersion: a.version, parentRunId: root.id, task, autonomy: 'approve', budgetUsd: 0.2, reservedUsd: 0.2, delegation: { rootRunId: root.id, depth: 1, key } })
    const st = runs.startStep(root.id, 'tool', 'delegate_to_agent', `{"agent":"${a.slug}"}`)
    model(a, c.id, 1400, 120, cost / 2)
    const search = runs.startStep(c.id, 'tool', 'search_documents', '{"query":"structured content"}')
    runs.finishStep(c.id, search.seq, { status: 'ok', resultChars: 1840, detail: { summary: '3 documents', target: '“structured content”', read: true } })
    model(a, c.id, 1000, 260, cost / 2)
    runs.finishAny(c.id, 'succeeded', { result: { answer, proposals: [], writes: 0, toolCalls: 1, model: DEMO_RUN_MODEL } })
    runs.finishStep(root.id, st.seq, { status: 'ok', resultChars: answer.length, detail: { summary: `${a.slug}: succeeded`, target: a.name, childRunId: c.id } })
    return { runId: c.id, agentId: a.id, status: 'succeeded', costUsd: cost }
  }
  const delegations = [
    child(researcher, 'demo-research', 'Find what our content says about structured content and reusable blocks.', 'Three posts cover it: "Hello world" (reusable blocks), "Connect an AI agent" (content as data) and the handbook page "Content model". No post explains references for editors yet.', 0.004),
    child(writer, 'demo-outline', 'Outline a post about structured content for editors, from the research in the input.', 'An outline in five sections: what structured content is, blocks you reuse, references, how the website shows them, and a checklist. Nothing was written: the outline is in this report.', 0.006),
  ]
  model(chief, root.id, 1200, 260, 0.003)
  runs.finishAny(root.id, 'succeeded', { result: { answer: 'The researcher found three posts on the topic and a gap (references for editors); the writer outlined a five-section post. Next: an editor decides whether to draft it.', proposals: [], writes: 0, toolCalls: 2, model: DEMO_RUN_MODEL,
    delegations, treeCostUsd: 0.015 } })
}

/**
 * TES-771: the review inbox (Tasks › Needs you). A finished run of the SEO reviewer left three proposals for two posts:
 * plain text fields (an excerpt, SEO titles and descriptions) and an image (the post's main image as its share image), so
 * the field diff, partial approve and edit before approve have something to show. The run is history (no model call ran)
 * and the proposals wait a week, like a real run's.
 */
export const DEMO_REVIEW_TASK = 'Check the SEO title and description of this week\'s posts and fix what is missing or too long'
export function seedReviewRun(app: App, projectId: string, owner: User) {
  if (!moduleEnabled(app, 'agents', projectId) || !moduleEnabled(app, 'ai', projectId)) return
  const agent = listAgents(app, projectId).find((a) => a.slug === DEMO_AGENT.slug)
  const cred = agent && agentCredential(app, agent)
  const runs = new RunStore(app.admin.db)
  if (!agent || !cred || runs.list(projectId, { agentId: agent.id }).length) return
  const store = app.store.load(app.dataset(app.project(projectId)))
  const doc = (id: string) => (store.get(`drafts.${id}`) ?? store.get(id) ?? null) as Record<string, unknown> | null
  const posts = ['type-for-long-articles', 'hello-world'].map((id) => [id, doc(id)] as const).filter((x): x is readonly [string, Record<string, unknown>] => !!x[1])
  if (posts.length < 2) return
  const run = runs.createQueued({ projectId, dataset: 'production', trigger: 'studio', starter: `user:${owner.id}`, userId: owner.id, starterAs: { kind: 'user', id: owner.id }, state: {},
    agentId: agent.id, agentVersion: agent.version, task: DEMO_REVIEW_TASK, autonomy: 'suggest', budgetUsd: 0.2, reservedUsd: 0.2 })
  const tag = { kind: 'token' as const, tokenId: cred.id, label: agent.name, via: 'agent', agentId: agent.id, agentName: agent.name, aiRunId: run.id }
  const seo = (d: Record<string, unknown>) => (d.seo ?? {}) as Record<string, unknown>
  const label: Record<string, string> = { excerpt: 'Excerpt', 'seo.metaTitle': 'SEO › Meta title', 'seo.metaDescription': 'SEO › Meta description', 'seo.ogImage': 'SEO › Og image' }
  const before = (d: Record<string, unknown>, path: string) => (path === 'excerpt' ? d.excerpt : seo(d)[path.slice(4)]) ?? null
  const propose = (id: string, d: Record<string, unknown>, set: Record<string, unknown>, summary: string) => {
    const step = runs.startStep(run.id, 'tool', 'propose_edit', JSON.stringify({ documentId: id, set: Object.keys(set) }))
    const fields = Object.keys(set).length
    runs.finishStep(run.id, step.seq, { status: 'ok', resultChars: summary.length,
      detail: { summary: `Proposed ${fields === 1 ? 'a change to one field' : `changes to ${fields} fields`}`, target: String(d.title ?? id) } })
    return proposalStore(app.admin.db).add({ source: 'run', runId: run.id, projectId, dataset: 'production', owner: `user:${owner.id}`, userId: owner.id, documentId: id,
      actions: [{ actionType: 'edit', id, patch: { set } }], tag, summary, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      result: { documentId: id, dataset: 'production', type: 'post', typeTitle: 'Post', title: String(d.title ?? id), created: false, summary, valid: true, errors: 0,
        changes: Object.entries(set).map(([path, after]) => ({ path, label: label[path] ?? path, before: before(d, path), after })) } })
  }
  const [[longId, long], [helloId, hello]] = posts
  const p1 = propose(longId, long, {
    'seo.metaTitle': 'Readable type for long articles: line length and scale',
    'seo.metaDescription': 'Make long articles easy to read with a few CSS rules: 60 to 75 characters a line, a calm line height and one type scale you keep.',
    excerpt: 'Three CSS rules that make long articles easy to read: line length, line height and one type scale.',
  }, 'A shorter SEO title with the keyphrase first, a description that names the three rules, and an excerpt that says what the reader gets.')
  const asset = (hello.mainImage as { asset?: unknown } | undefined)?.asset
  const p2 = propose(helloId, hello, {
    'seo.metaTitle': 'Hello world: our first post on a headless CMS',
    ...(asset && !seo(hello).ogImage ? { 'seo.ogImage': { _type: 'image', asset } } : {}),
  }, 'A title in sentence case under 60 characters, and the main image as the share image (the post had none).')
  runs.addUsage(run.id, { inputTokens: 5200, outputTokens: 640, costUsd: 0.008 })
  runs.finishAny(run.id, 'succeeded', { result: { answer: `Checked two posts. Proposed a shorter SEO title, a fuller description and a clearer excerpt for "${String(long.title)}", and a sentence-case title with a share image for "${String(hello.title)}". Nothing is written until a person applies the proposals in the Inbox.`,
    proposals: [p1.id, p2.id], writes: 0, toolCalls: 2, model: null } })
}

/**
 * TES-551 (M4): memory is only what a person accepts. The Demo agent proposes a house rule it noticed; it is in no prompt
 * until a project admin accepts it in Settings › AI › Instructions › Proposed (or rejects it).
 */
export const DEMO_PROPOSAL = 'headlines-in-sentence-case'
export function seedProposal(app: App, projectId: string, token: ApiToken) {
  if (!moduleEnabled(app, 'ai', projectId) || instructionStore(app).bySlug('project', projectId, DEMO_PROPOSAL)) return
  proposeInstruction(app, app.identity.access({ kind: 'token', token } as never, projectId), {
    slug: DEMO_PROPOSAL, title: 'Headlines in sentence case',
    body: 'Write headlines and titles in sentence case: capitalize the first word and names only ("Connect an AI agent", not "Connect An AI Agent").',
    reason: 'Editors changed three title-case headlines back to sentence case this week.',
  }, { surface: 'mcp' })
}

/**
 * TES-551: the demo's layered instructions: an instance default (it reaches every project of the demo server), the
 * project's voice, a rule for the staging dataset, one for the assistant only, an auto instruction for blog posts and an
 * on-request one (a skill the assistant and MCP agents read when they write a press release). TES-777: the persona
 * SEO writer with an instruction limited to it. Existing ones (a seed run on a server that has them) are left as they are.
 */
export function seedInstructions(app: App, projectId: string, owner: User, opts: { /** the instance default too (not for a demo next to real projects) */ instance?: boolean } = {}) {
  const editor = { actor: { kind: 'system', id: null, label: 'Demo seed' } as const, principal: { kind: 'user', user: owner } as Principal }
  const add = (scope: InstructionScope, body: Record<string, unknown>) => {
    const store = instructionStore(app)
    if (store.bySlug(scope.level, scopeIdOf(scope), String(body.slug))) return
    saveInstruction(app, editor, scope, body, null)
  }
  if (opts.instance !== false) add({ level: 'instance' }, { slug: 'plain-language', title: 'Plain language', body: 'Write for everyone: short sentences, common words, one idea per paragraph. Alt text says what an image shows, not what it is ("A cyclist on a mountain road", not "Image").' })
  add({ level: 'project', projectId }, { slug: 'brand-voice', title: 'Brand voice', body: 'Write in a friendly, concise tone. Address the reader as "you". Always provide alt text for images.' })
  add({ level: 'project', projectId }, { slug: 'blog-posts', title: 'Blog posts', activation: 'auto', appliesTo: { types: ['post'] }, body: 'Blog posts end with one sentence that invites the reader to the next step (another post, the newsletter, a product page). No exclamation marks in titles.' })
  add({ level: 'project', projectId }, { slug: 'press-release', title: 'Writing a press release', activation: 'on_request', description: 'Read it before you write or review a press release or an announcement of the Demo site.',
    body: '# Press releases\n\n1. Headline: what happened, in at most 70 characters.\n2. First paragraph: who, what, when, where; the date in the form 22 November 2026.\n3. One quote from a named person, written as they would say it.\n4. A boilerplate paragraph "About the Demo site" at the end.\n5. Save it as a draft post with the tag "press"; never publish it yourself.' })
  if (app.admin.dataset(projectId, 'staging')) {
    add({ level: 'dataset', projectId, dataset: 'staging' }, { slug: 'staging-content', title: 'Staging content', body: 'This is the staging dataset: use placeholder prices (0.00 EUR) and start every new title with "[Test]" so test content is never mistaken for real content.' })
  }
  // TES-777: a persona of the project, and an instruction that applies only while it is picked.
  if (!storedPersonas(app, 'project', projectId).list.some((p) => p.id === 'seo-writer')) {
    setPersonas(app, 'project', projectId, { personas: [...storedPersonas(app, 'project', projectId).list, { id: 'seo-writer', name: 'SEO writer', description: 'Writes posts to a brief, with a focus keyword and SEO fields',
      starters: ['Write a post about our spring collection', 'Improve the SEO fields of the latest post', 'Suggest five headlines for a post about agents'] }] }, { toolsets: null })
  }
  // TES-782: "persona-<id>" is the persona's own instruction (How it answers, in the persona editor).
  add({ level: 'project', projectId }, { slug: 'persona-seo-writer', title: 'How SEO writer answers', appliesTo: { personas: ['seo-writer'] },
    body: 'Start from a brief: the reader, the focus keyword and the one thing to remember. Use the focus keyword in the title, the first paragraph and the SEO description. Fill the SEO title (at most 60 characters) and the SEO description (120 to 158 characters).' })
  // TES-966: the assistant takes no instructions of its own; one of the project limited to it says what holds in every persona.
  add({ level: 'project', projectId }, { slug: 'assistant-answers', title: 'How the assistant answers', appliesTo: { surfaces: ['assistant'] },
    body: 'You help the editors of the Demo site (its blog posts, pages and media). Answer briefly and in plain English. Follow the editorial handbook (search the knowledge base) for style, SEO fields and publishing rules, and cite its pages. Suggest changes as drafts; never invent facts, prices or dates.' })
}

/** TES-983: the public files of the library, for the demo's media traffic. */
function demoMediaFiles(app: App, ctx: Ctx): DemoMediaFile[] {
  const lib = mediaLibrary(app)
  const used = new Set((lib.list(ctx, parseListQuery({ usage: 'used', pageSize: '500' })).assets as { _id: string }[]).map((a) => a._id))
  return lib.assets(ctx).filter((d) => fileVisibility(d).visibility === 'public').map((d) => ({ dataset: ctx.ds.name, hash: String(d.assetId), size: Number(d.size) || 0, kind: kindOf(String(d.mimeType ?? '')), used: used.has(d._id) }))
}

/**
 * TES-849: `_createdAt` of the demo blog's authors, categories and posts, spread over the weeks before the seed (fixed
 * days, so the dashboard's curves have a shape): two authors in the period before the dashboard's 30 days and the rest
 * in it, the categories in it, and the posts in the order of their publishing dates. Posts dated from the seed time (the
 * news posts) keep it, as do the documents other parts of the seed create. Needs `keepCreatedAt`.
 */
const DEMO_AUTHOR_DAYS = [55, 45, 24, 17, 12, 8, 3], DEMO_CATEGORY_DAYS = [29, 18, 7, 6, 5, 4], DEMO_POST_DAYS = [27, 26, 22, 19, 18, 14, 10, 9, 5, 2]
export function demoCreatedAt(actions: Action[], now = Date.now()): Action[] {
  const ago = (days: number) => new Date(now - days * 86_400_000 - 3 * 3_600_000).toISOString()
  const posts = actions.filter((a): a is Extract<Action, { actionType: 'create' }> & { attributes: Record<string, unknown> } => a.actionType === 'create' && a.type === 'post' && !!a.attributes)
    .filter((a) => typeof a.attributes.publishedAt === 'string' && Date.parse(a.attributes.publishedAt as string) < now - 86_400_000)
    .sort((x, y) => String(x.attributes.publishedAt).localeCompare(String(y.attributes.publishedAt)))
  const at = new Map(posts.map((a, i) => [a, ago(DEMO_POST_DAYS[Math.min(i, DEMO_POST_DAYS.length - 1)])]))
  let author = 0, category = 0
  return actions.map((a) => {
    if (a.actionType !== 'create') return a
    const days = a.type === 'author' ? DEMO_AUTHOR_DAYS[author++] : a.type === 'category' ? DEMO_CATEGORY_DAYS[category++] : undefined
    const when = days !== undefined ? ago(days) : at.get(a as never)
    return when ? { ...a, attributes: { ...a.attributes, _createdAt: when } } : a
  })
}
