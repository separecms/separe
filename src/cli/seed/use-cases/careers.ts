// The use case "Careers pages and job postings" (separe.dev/use-cases/careers): the careers site of Fennick Robotics, an
// invented maker of warehouse robots in Brno. Job postings follow the careers guide (JobPosting structured data from the
// SEO plugin, a closing date, a city that is required unless the job is remote, ATS fields), with a department, a hiring
// manager and a hiring stage added. Departments, office locations and a careers page give the site its other pages.
// Applications arrive through a form with a private CV upload and a reference to the posting, and the hiring managers
// triage them in Submissions. Two automations take postings offline the day after they close and give each application
// to the posting's hiring manager. The model and the content follow the use-case page (separe-web, cases/careers.ts) and
// its screenshot script (scripts/use-case-shots/careers.mjs).
import { defineForm } from '../../../../sdk/forms.js'
import type { SchemaDefinition, TypeDef } from '../../../schema/types.ts'
import { automations } from '../../../automations/service.ts'
import type { Doc, ImageValue, PersonKey, UseCase, UseCaseKit } from './kit.ts'

const SITE = 'Fennick Robotics'
const TZ = 'Europe/Prague'

// ------------------------------------------------------------------ the schema
const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CONTRACTOR', 'TEMPORARY', 'INTERN']
const STAGES = [
  { value: 'open', title: 'Open' },
  { value: 'interviewing', title: 'Interviewing' },
  { value: 'offer', title: 'Offer out' },
  { value: 'filled', title: 'Filled' },
]

/** The JobPosting item of the SEO plugin; `directApply` when people apply with the form on the page. */
const jobPostingSeo = (directApply: boolean) => ({ jsonLd: [{ _key: 'jobPosting', _type: 'seoJsonLd', preset: 'JobPosting', ...(directApply ? { directApply: true } : {}) }] })

export const JOB_APPLICATION = defineForm({
  name: 'jobApplication', title: 'Job applications', icon: 'briefcase',
  description: 'The form on every posting page. The page sends the posting it is on; the CV is a private PDF of up to 5 MB.',
  maxFiles: 1, maxFileMb: 5, accept: 'application/pdf',
  fields: [
    { name: 'posting', type: 'reference', title: 'Position', to: 'jobPosting', required: true },
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'portfolio', type: 'url', title: 'Portfolio or LinkedIn' },
    { name: 'coverLetter', type: 'text', title: 'Cover letter', required: true, max: 5000 },
    { name: 'cv', type: 'file', title: 'CV', description: 'A PDF, up to 5 MB.' },
    { name: 'consent', type: 'boolean', consent: true, title: 'I agree that my application is kept for six months and then deleted.' },
  ],
  preview: { select: { title: 'name', subtitle: 'email' } },
}) as unknown as TypeDef

export const CAREERS_SCHEMA: SchemaDefinition = { types: [
  { name: 'jobPosting', type: 'document', title: 'Job posting', icon: 'briefcase',
    description: 'An open position. The website lists it until its closing date, and the SEO plugin adds the JobPosting markup Google\'s job search reads. Fields under ATS are written by an import from the applicant tracking system.',
    groups: [
      { name: 'posting', title: 'Posting', default: true },
      { name: 'place', title: 'Location and pay' },
      { name: 'ats', title: 'ATS' },
      { name: 'seo', title: 'SEO' },
    ],
    fieldsets: [
      { name: 'dates', title: 'Dates', columns: 2 },
      { name: 'salary', title: 'Salary range', description: 'Shown on the posting and in the JobPosting markup. Leave it empty only when the ATS owns it.', columns: 2 },
    ],
    preview: { select: { title: 'title', subtitle: 'department->title' } },
    // The article layout: the description on the writing canvas, the hiring facts in the sidebar. The SEO tab keeps
    // its own form (the field is left out without the SEO plugin, so no panel names it).
    editor: {
      mode: 'article', title: 'title', body: 'description',
      panels: [
        { name: 'hiring', title: 'Hiring', fields: ['department', 'hiringManager', 'stage'] },
        { name: 'posting', title: 'Posting', fields: ['employmentType', 'datePosted', 'validThrough', 'slug'] },
        { name: 'place', title: 'Location and pay', group: 'posting', fields: ['remote', 'locality', 'country', 'salaryMin', 'salaryMax', 'salaryCurrency', 'salaryUnit'] },
      ],
    },
    orderings: [
      { name: 'closing', title: 'Closing soonest', by: [{ field: 'validThrough', direction: 'asc' }] },
      { name: 'newest', title: 'Newest', by: [{ field: 'datePosted', direction: 'desc' }] },
    ],
    validation: [
      { expr: 'defined(@.description) || defined(@.atsContent)', message: 'Write a description' },
      { expr: '!defined(@.salaryMin) || !defined(@.salaryMax) || @.salaryMax >= @.salaryMin', message: 'The salary range ends below its start' },
    ],
    fields: [
      { name: 'title', type: 'string', group: 'posting', validation: { required: true, max: 80 } },
      { name: 'slug', type: 'slug', group: 'posting', options: { source: 'title' }, validation: { required: true } },
      { name: 'department', type: 'reference', group: 'posting', to: [{ type: 'department' }], validation: { required: true }, inverse: { name: 'postings', title: 'Postings' } },
      { name: 'hiringManager', type: 'user', title: 'Hiring manager', group: 'posting', description: 'Gets the applications for this posting.' },
      { name: 'stage', type: 'string', title: 'Hiring stage', group: 'posting', initialValue: 'open', description: 'Where hiring for this posting stands. The website does not show it.', options: { list: STAGES, layout: 'radio' } },
      { name: 'employmentType', type: 'array', title: 'Employment type', group: 'posting', of: [{ type: 'string' }], options: { list: EMPLOYMENT_TYPES }, validation: { required: true } },
      { name: 'datePosted', type: 'date', title: 'Date posted', group: 'posting', fieldset: 'dates', validation: { required: true } },
      { name: 'validThrough', type: 'date', title: 'Closing date', group: 'posting', fieldset: 'dates', description: 'The last day to apply. The posting goes offline the day after.' },
      { name: 'description', type: 'array', group: 'posting', of: [{ type: 'block' }] },
      { name: 'remote', type: 'boolean', title: 'Remote', group: 'place', description: 'On: the job is done from home, and the city is hidden. Set the country applicants must live in.' },
      { name: 'locality', type: 'string', title: 'City', group: 'place', hidden: { field: 'remote', op: '==', value: true }, validation: { required: true } },
      { name: 'country', type: 'country', group: 'place', validation: { required: true } },
      { name: 'salaryMin', type: 'number', title: 'Salary from', group: 'place', fieldset: 'salary', validation: { min: 0 } },
      { name: 'salaryMax', type: 'number', title: 'Salary up to', group: 'place', fieldset: 'salary', validation: { min: 0 } },
      { name: 'salaryCurrency', type: 'string', title: 'Currency', group: 'place', fieldset: 'salary', options: { list: ['EUR', 'CZK', 'PLN', 'GBP', 'USD'] } },
      { name: 'salaryUnit', type: 'string', title: 'Per', group: 'place', fieldset: 'salary', options: { list: ['HOUR', 'MONTH', 'YEAR'] } },
      { name: 'applyUrl', type: 'url', title: 'Apply link', group: 'ats', description: 'Empty: the application form on the page.' },
      { name: 'externalId', type: 'string', title: 'ATS id', group: 'ats', readOnly: true, validation: { unique: true } },
      { name: 'atsUpdatedAt', type: 'datetime', title: 'Changed in the ATS', group: 'ats', readOnly: true },
      { name: 'atsContent', type: 'text', title: 'Description from the ATS', group: 'ats', readOnly: true, description: 'HTML, written by the import.' },
      { name: 'seo', type: 'seo', title: 'SEO', group: 'seo', initialValue: jobPostingSeo(false) },
    ] },
  { name: 'department', type: 'document', title: 'Department', icon: 'users',
    description: 'A team with its own page on the careers site (/careers/teams/…), listing its open postings.',
    preview: { select: { title: 'title', subtitle: 'intro' } },
    fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
      { name: 'lead', type: 'user', title: 'Team lead', description: 'Usually the hiring manager of the team\'s postings.' },
      { name: 'intro', type: 'text', options: { rows: 3 }, validation: { max: 300 } },
    ] },
  { name: 'location', type: 'document', title: 'Location', icon: 'map-pin', featuredImage: 'photo',
    description: 'A place people work from: an office, a service hub, or remote. The careers page shows them under Where we work.',
    fieldsets: [{ name: 'place', title: 'Place', columns: 2 }],
    preview: { select: { title: 'title', subtitle: 'kind', media: 'photo' } },
    fields: [
      { name: 'title', type: 'string', validation: { required: true } },
      { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
      { name: 'kind', type: 'string', validation: { required: true }, options: { layout: 'radio', list: [
        { value: 'headquarters', title: 'Headquarters' }, { value: 'office', title: 'Office' }, { value: 'serviceHub', title: 'Service hub' }, { value: 'remote', title: 'Remote' },
      ] } },
      { name: 'city', type: 'string', fieldset: 'place', hidden: { field: 'kind', op: '==', value: 'remote' }, validation: { required: true } },
      { name: 'country', type: 'country', fieldset: 'place' },
      { name: 'address', type: 'text', options: { rows: 2 }, hidden: { field: 'kind', op: '==', value: 'remote' } },
      { name: 'teamSize', type: 'number', title: 'People here', validation: { min: 0, integer: true } },
      { name: 'intro', type: 'text', options: { rows: 3 }, validation: { max: 400 } },
      { name: 'photo', type: 'image', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string', validation: { required: true, message: 'Describe the photo for people who cannot see it' } }] },
    ] },
  { name: 'careersPage', type: 'document', title: 'Careers page', icon: 'layout-template', singleton: true,
    description: 'The careers home page (/careers): the opening, what we offer, how hiring works, where we work and common questions. The list of open postings comes from the postings themselves.',
    groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
    fields: [
      { name: 'heading', type: 'string', group: 'content', validation: { required: true, max: 80 } },
      { name: 'intro', type: 'text', group: 'content', options: { rows: 3 }, validation: { max: 400 } },
      { name: 'image', type: 'image', group: 'content', options: { hotspot: true }, fields: [{ name: 'alt', type: 'string', validation: { required: true } }] },
      { name: 'benefits', type: 'array', title: 'What we offer', group: 'content', validation: { max: 8 }, of: [{ type: 'object', name: 'benefit', fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'text', type: 'text', options: { rows: 2 } },
      ] }] },
      { name: 'hiringSteps', type: 'array', title: 'How hiring works', group: 'content', of: [{ type: 'object', name: 'hiringStep', fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'text', type: 'text', options: { rows: 2 } },
      ] }] },
      { name: 'locations', type: 'array', title: 'Where we work', group: 'content', of: [{ type: 'reference', to: [{ type: 'location' }] }] },
      { name: 'faq', type: 'array', title: 'Questions', group: 'content', of: [{ type: 'object', name: 'question', fields: [
        { name: 'question', type: 'string', validation: { required: true } },
        { name: 'answer', type: 'text', validation: { required: true } },
      ] }] },
      { name: 'seo', type: 'seo', title: 'SEO', group: 'seo' },
    ] },
  { name: 'siteSettings', type: 'document', title: 'Site settings', icon: 'settings', singleton: true, options: { comments: false },
    description: 'The site name and the SEO defaults. The organization here is the hiring organization of every JobPosting.',
    fields: [
      { name: 'siteName', type: 'string', validation: { required: true } },
      { name: 'seo', type: 'seoSite', title: 'SEO' },
    ] },
  JOB_APPLICATION,
] as TypeDef[] }

// ------------------------------------------------------------------ automations
const EXPIRY = {
  id: 'job-expiry',
  title: 'Take job postings offline after their closing date',
  description: 'The day after a posting\'s closing date, it goes offline and drops off the careers page. A later closing date moves the run.',
  trigger: { type: 'date.relative', types: ['jobPosting'], field: 'validThrough', offset: 'P1D', timezone: TZ },
  steps: [{ id: 'offline', type: 'content.unpublish', title: 'Take the posting offline', with: { id: { expr: '$trigger.documentId' } } }],
}
const TO_MANAGER = {
  id: 'application-to-manager',
  title: 'Give each application to the hiring manager',
  description: 'A new application goes to the hiring manager of the posting it names, in review, with a follow-up in three days.',
  trigger: { type: 'form.submitted', form: 'jobApplication' },
  steps: [
    { id: 'posting', type: 'query', title: 'Find the posting', with: {
      query: '*[_type == "jobPosting" && _id == $id][0]{ title, "manager": hiringManager.id }',
      params: { id: { expr: '$trigger.submission.posting._ref' } } } },
    { id: 'hasManager', type: 'if', title: 'Has a hiring manager?', then: ['assign'], with: { condition: { expr: 'defined($steps.posting.result.manager)' } } },
    { id: 'assign', type: 'submission.update', title: 'Assign it', with: {
      id: { expr: '$trigger.documentId' }, status: 'in_progress', assignee: { expr: '$steps.posting.result.manager' }, followUp: 'P3D' } },
  ],
}

// ------------------------------------------------------------------ drawn pictures (flat illustrations)
const W = 1600, H = 1067
const NAVY = '#1f3a5f', YELLOW = '#f2b134'
const floor = (wall: string, ground: string, y = 760) => `<rect width="${W}" height="${H}" fill="${wall}"/><rect y="${y}" width="${W}" height="${H - y}" fill="${ground}"/>`
const shelf = (x: number, y: number, w: number, h: number) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#5d6b78" stroke-width="10"/>${
  [1, 2, 3].map((r) => `<rect x="${x}" y="${y + (h * r) / 4}" width="${w}" height="8" fill="#5d6b78"/>`).join('')}${
  Array.from({ length: 12 }, (_, i) => { const r = i % 4, c = Math.floor(i / 4); return `<rect x="${x + 18 + c * (w / 3)}" y="${y + 12 + (h * r) / 4}" width="${w / 3 - 36}" height="${h / 4 - 24}" fill="${['#3d6fa3', '#4f86bf', '#2f5d8c'][(i * 5) % 3]}"/>` }).join('')}`
const robot = (x: number, y: number, tote = true) => `<rect x="${x}" y="${y}" width="190" height="56" rx="12" fill="${YELLOW}"/><rect x="${x + 14}" y="${y + 12}" width="40" height="10" rx="5" fill="#2b2b2b"/>${
  tote ? `<rect x="${x + 35}" y="${y - 62}" width="120" height="62" rx="6" fill="#3d6fa3"/>` : ''}<circle cx="${x + 36}" cy="${y + 60}" r="14" fill="#2b2b2b"/><circle cx="${x + 154}" cy="${y + 60}" r="14" fill="#2b2b2b"/>`
const lane = (y: number) => Array.from({ length: 16 }, (_, i) => `<rect x="${i * 110}" y="${y}" width="60" height="8" fill="#e9d38a"/>`).join('')
const windows = (x: number, y: number, n: number, w: number, h: number, gap: number) => Array.from({ length: n }, (_, i) => `<rect x="${x + i * (w + gap)}" y="${y}" width="${w}" height="${h}" fill="#cfe0ec" stroke="#f7f5f1" stroke-width="10"/>`).join('')
const desk = (x: number, y: number, w = 300) => `<rect x="${x}" y="${y}" width="${w}" height="16" fill="#e9e3d8"/><rect x="${x + 14}" y="${y + 16}" width="10" height="120" fill="#6b655c"/><rect x="${x + w - 24}" y="${y + 16}" width="10" height="120" fill="#6b655c"/>`
const screen = (x: number, y: number) => `<rect x="${x}" y="${y}" width="120" height="76" rx="6" fill="#2f3337"/><rect x="${x + 8}" y="${y + 8}" width="104" height="60" fill="#5b8fc9"/><rect x="${x + 54}" y="${y + 76}" width="12" height="26" fill="#2f3337"/>`

const PICTURES = {
  logo: { title: 'Fennick Robotics logo', alt: 'Fennick Robotics logo: a yellow F on dark blue', width: 512, height: 512,
    svg: `<rect width="512" height="512" rx="96" fill="${NAVY}"/><path d="M150 380V132h210v52H212v52h128v50H212v94z" fill="${YELLOW}"/>` },
  hall: { title: 'The test hall in Brno', alt: 'A warehouse test hall with tall blue shelves and yellow robots carrying totes along marked lanes',
    svg: `${floor('#e4e7ea', '#b9bec4', 700)}${shelf(80, 160, 420, 540)}${shelf(1100, 160, 420, 540)}${lane(760)}${lane(930)}${robot(560, 660)}${robot(860, 830)}${robot(300, 860, false)}<rect x="620" y="300" width="360" height="220" fill="#f4f1ea" stroke="#5d6b78" stroke-width="8"/>${screen(740, 360)}` },
  brno: { title: 'Brno headquarters', alt: 'A low office building with tall windows next to a factory hall with a sawtooth roof',
    svg: `${floor('#dfe9f2', '#9fb08f', 820)}<rect x="120" y="360" width="620" height="460" fill="#f1efe9"/>${windows(160, 410, 5, 96, 150, 22)}${windows(160, 610, 5, 96, 150, 22)}<rect x="780" y="420" width="700" height="400" fill="#c9ced3"/><path d="M780 420 L870 320 L870 420 L960 320 L960 420 L1050 320 L1050 420 L1140 320 L1140 420 L1230 320 L1230 420 L1320 320 L1320 420 L1410 320 L1410 420 L1480 360 L1480 420 Z" fill="#9aa3ab"/><rect x="1000" y="620" width="220" height="200" fill="${NAVY}"/><rect x="200" y="300" width="300" height="50" fill="${NAVY}"/><rect x="215" y="312" width="26" height="26" fill="${YELLOW}"/>` },
  rotterdam: { title: 'Rotterdam service hub', alt: 'A service workshop with a yellow robot on a lift, a workbench and a white van at the open door',
    svg: `${floor('#e8e6e1', '#a9a49b', 760)}<rect x="980" y="260" width="500" height="500" fill="#cfd8df"/><rect x="1020" y="540" width="380" height="180" rx="20" fill="#f6f6f4"/><rect x="1300" y="560" width="90" height="80" fill="#cfe0ec"/><circle cx="1090" cy="730" r="36" fill="#2b2b2b"/><circle cx="1330" cy="730" r="36" fill="#2b2b2b"/><rect x="180" y="600" width="420" height="30" fill="#7f8a94"/><rect x="230" y="630" width="20" height="130" fill="#5d6b78"/><rect x="530" y="630" width="20" height="130" fill="#5d6b78"/>${robot(300, 540)}${desk(640, 620, 260)}<rect x="680" y="380" width="200" height="140" fill="#8a7f70"/>` },
  munich: { title: 'Munich sales office', alt: 'A small office with two desks, monitors and a large window over the city',
    svg: `${floor('#f1ede6', '#c9b79f', 800)}<rect x="260" y="140" width="1080" height="420" fill="#cfe0ec" stroke="#f7f5f1" stroke-width="18"/>${[360, 520, 700, 880, 1060, 1200].map((x, i) => `<rect x="${x}" y="${560 - [140, 220, 180, 260, 160, 200][i]}" width="110" height="${[140, 220, 180, 260, 160, 200][i]}" fill="#aab8c4"/>`).join('')}${desk(300, 660, 420)}${desk(880, 660, 420)}${screen(420, 560)}${screen(1000, 560)}<rect x="560" y="700" width="70" height="80" rx="12" fill="${NAVY}"/><rect x="1140" y="700" width="70" height="80" rx="12" fill="${NAVY}"/>` },
  remote: { title: 'Working from home', alt: 'A desk at home with a laptop, a lamp and a plant by a window',
    svg: `${floor('#efe7dc', '#b8a48c', 820)}<rect x="900" y="160" width="460" height="400" fill="#cfe0ec" stroke="#f7f5f1" stroke-width="18"/>${desk(300, 640, 640)}<rect x="520" y="560" width="200" height="80" rx="6" fill="#2f3337"/><rect x="500" y="636" width="240" height="10" fill="#9aa3ab"/><rect x="380" y="470" width="10" height="170" fill="#6b655c"/><path d="M340 470 L430 470 L400 420 L370 420 Z" fill="${YELLOW}"/><rect x="780" y="580" width="60" height="60" rx="8" fill="#b8a48c"/><circle cx="810" cy="550" r="44" fill="#6f8f6a"/>` },
}

// ------------------------------------------------------------------ the content (invented)
const slug = (current: string) => ({ _type: 'slug', current })
const userRef = (k: UseCaseKit, p: PersonKey) => ({ _type: 'userRef', id: k.user(p).id })

const DEPARTMENTS: [id: string, title: string, lead: PersonKey, intro: string][] = [
  ['engineering', 'Engineering', 'elif', 'Software, firmware and the robots themselves. Eleven engineers in Brno and two in Rotterdam, working in English.'],
  ['field-service', 'Field service', 'jonas', 'The people who install our robots at customer sites and keep them running, from Rotterdam and Brno.'],
  ['design', 'Design', 'amara', 'The screens operators use on the warehouse floor, designed with the people who use them.'],
  ['sales', 'Sales', 'kenji', 'Warehouse operators in Germany, Austria, Switzerland and the Benelux, from the first site visit to the signed order.'],
  ['operations', 'Operations', 'jonas', 'Manufacturing, supply chain and quality in Brno, where every robot is built and tested.'],
]

/** [id, title, kind, city, country, address, people, picture, intro] */
const LOCATIONS: [string, string, string, string | null, string | null, string | null, number, keyof typeof PICTURES, string][] = [
  ['brno', 'Brno headquarters', 'headquarters', 'Brno', 'CZ', 'Vlárská 22\n628 00 Brno', 140, 'brno', 'Engineering, design, the assembly line and the test hall, where every new release drives 200 robots before a customer sees it.'],
  ['rotterdam', 'Rotterdam service hub', 'serviceHub', 'Rotterdam', 'NL', 'Waalhaven Oostzijde 81\n3087 BM Rotterdam', 18, 'rotterdam', 'Field service for the Netherlands and Belgium: a workshop, spare parts and the vans our technicians drive to customer sites.'],
  ['munich', 'Munich sales office', 'office', 'Munich', 'DE', 'Landsberger Straße 110\n80339 München', 9, 'munich', 'Sales and solution engineering for Germany, Austria and Switzerland, a short drive from most of our German customers.'],
  ['remote', 'Remote in Europe', 'remote', null, null, null, 12, 'remote', 'Some roles are remote within one country, which the posting names. Remote colleagues spend a week in Brno every two months.'],
]

interface Posting {
  id: string; title: string; dept: string; manager: PersonKey; types: string[]; posted: number; closes: number
  remote: boolean; city: string | null; country: string; salary: [number, number, string, string] | null; stage: string
  intro: string[]; does: string[]; brings: string[]; offer: string; hiring: string; meta?: string
}

const POSTINGS: Posting[] = [
  { id: 'robotics-software-engineer', title: 'Robotics software engineer', dept: 'engineering', manager: 'elif', types: ['FULL_TIME'], posted: -12, closes: 24,
    remote: false, city: 'Brno', country: 'CZ', salary: [78000, 96000, 'EUR', 'YEAR'], stage: 'interviewing',
    intro: ['Our robots move totes between shelves and packing stations in warehouses across Europe. You will work on the software that plans their routes and keeps 200 of them from getting in each other\'s way.',
      'The team is eleven engineers in Brno and two in Rotterdam. We work in English.'],
    does: ['Write and test path planning and fleet coordination in C++ and Python.', 'Run new releases in our test hall in Brno before they reach a customer.', 'Read the logs of a fleet that stopped and find out why.', 'Spend a week a year at a customer site, next to the field service team.'],
    brings: ['Three years or more of C++ on systems that run all day.', 'Some experience with ROS 2, motion planning or simulation.', 'Clear written English: design notes are how we decide.'],
    offer: '€78,000 to €96,000 a year, depending on experience. 25 days of holiday, a training budget of €2,000 a year and help with moving to Brno.',
    hiring: 'A 30-minute call with Elif, who leads engineering. Then a paid take-home task of about three hours, and a half day in Brno where you talk it through with two engineers. We decide within a week of that visit.',
    meta: 'Plan the routes of 200 warehouse robots in C++ and Python. Full time in Brno, €78,000 to €96,000 a year.' },
  { id: 'embedded-firmware-engineer', title: 'Embedded firmware engineer', dept: 'engineering', manager: 'elif', types: ['FULL_TIME'], posted: -9, closes: 30,
    remote: false, city: 'Brno', country: 'CZ', salary: [72000, 90000, 'EUR', 'YEAR'], stage: 'open',
    intro: ['Each robot has four motor controllers, a safety controller and a battery board. You will write the firmware that runs on them and keeps a 300 kg robot still when it should be.'],
    does: ['Develop firmware in C for STM32 motor and safety controllers.', 'Bring up new boards with the hardware team, on the bench and in the test hall.', 'Keep the safety functions within our IEC 61508 process, with tests and reviews.'],
    brings: ['Five years or more of embedded C on microcontrollers.', 'Experience with CAN bus and motor control.', 'Functional safety experience helps, but is not a must.'],
    offer: '€72,000 to €90,000 a year. 25 days of holiday, a lab with its own test equipment and help with moving to Brno.',
    hiring: 'A call with Elif, then a technical interview where you review a piece of our firmware with two engineers, then a half day in the lab in Brno. Two to three weeks in total.' },
  { id: 'field-service-technician', title: 'Field service technician, Benelux', dept: 'field-service', manager: 'jonas', types: ['FULL_TIME'], posted: -6, closes: 21,
    remote: false, city: 'Rotterdam', country: 'NL', salary: [24, 31, 'EUR', 'HOUR'], stage: 'interviewing',
    intro: ['Our robots run in 14 warehouses in the Netherlands and Belgium. You keep them running: you install new fleets, service them every quarter and come out when one stops.'],
    does: ['Install and commission robot fleets at customer sites, with a second technician.', 'Carry out the quarterly maintenance: wheels, batteries, sensors and software updates.', 'Take your turn on call, one week in five, and fix faults on site.'],
    brings: ['A technical education in mechatronics, electrical engineering or similar.', 'Two years or more of servicing machines at customer sites.', 'A driving licence, Dutch or Flemish, and enough English for the reports.'],
    offer: '€24 to €31 an hour, plus an on-call allowance. A company van, a phone and a laptop, and a week of training in Brno in your first month.',
    hiring: 'A call with Jonas, who leads field service. Then a paid day with one of our technicians at a customer site near Rotterdam. We decide within a week.' },
  { id: 'product-designer', title: 'Product designer, operator interfaces', dept: 'design', manager: 'amara', types: ['FULL_TIME', 'CONTRACTOR'], posted: -15, closes: 10,
    remote: true, city: null, country: 'DE', salary: [68000, 82000, 'EUR', 'YEAR'], stage: 'interviewing',
    intro: ['Operators use our touch screens with gloves on, in cold halls, while a robot waits for them. You will design those screens and test them on the floor.',
      'You work from anywhere in Germany and join the team in Brno for a week every two months.'],
    does: ['Design the station and fleet screens, from sketches to specs the engineers build from.', 'Visit two customer warehouses a quarter and watch the screens in use.', 'Test new flows with operators in our test hall before they ship.'],
    brings: ['Four years or more of interaction design for products people use at work.', 'A portfolio that shows how you tested a design with its users.', 'Working German and English.'],
    offer: '€68,000 to €82,000 a year as an employee, or a matching day rate as a contractor. Travel to Brno and to customers is paid.',
    hiring: 'A call with Amara, who leads design. Then an hour where you walk us through one project from your portfolio, and a visit to a customer warehouse with Amara. There is no take-home task.',
    meta: 'Design the touch screens warehouse operators use with gloves on. Remote in Germany, €68,000 to €82,000 a year.' },
  { id: 'sales-engineer-dach', title: 'Sales engineer, DACH', dept: 'sales', manager: 'kenji', types: ['FULL_TIME'], posted: -20, closes: 14,
    remote: false, city: 'Munich', country: 'DE', salary: [85000, 110000, 'EUR', 'YEAR'], stage: 'offer',
    intro: ['Warehouse operators in Germany, Austria and Switzerland ask us how many robots they need and what they will save. You answer that with them, from the first site visit to the signed order.'],
    does: ['Visit warehouses, measure their flows and size a fleet with our simulation tool.', 'Write the proposals and present them with the account manager.', 'Hand each new customer over to field service with an installation plan.'],
    brings: ['Five years or more in intralogistics, as a sales engineer, consultant or project engineer.', 'Fluent German and good English.', 'Travel of about two days a week.'],
    offer: '€85,000 to €110,000 a year, of which up to 15 % is a bonus on signed orders. A company car and 28 days of holiday.',
    hiring: 'A call with Kenji, who leads sales. Then a case interview: you size a fleet for a warehouse we describe and present it to Kenji and an engineer. Then a meeting with our CEO in Munich or Brno.' },
  { id: 'manufacturing-intern', title: 'Manufacturing intern', dept: 'operations', manager: 'jonas', types: ['INTERN'], posted: -2, closes: 45,
    remote: false, city: 'Brno', country: 'CZ', salary: [1400, 1400, 'EUR', 'MONTH'], stage: 'open',
    intro: ['Three months on our assembly line in Brno, for students of mechanical engineering, mechatronics or industrial engineering. You build robots with the team and run one improvement project of your own.'],
    does: ['Assemble and test drive units and chassis with an experienced technician.', 'Measure one step of the line and propose how to make it faster or safer.', 'Present your project to the operations team at the end.'],
    brings: ['Technical studies, at least in your second year.', 'Care with tools and with measurements.', 'Czech or English.'],
    offer: '€1,400 a month, full time, for three months. A mentor on the line, lunch in the canteen and a reference at the end.',
    hiring: 'A short call with Jonas, then a visit to the line in Brno. We answer within ten days.' },
  { id: 'quality-engineer', title: 'Quality engineer', dept: 'operations', manager: 'jonas', types: ['FULL_TIME'], posted: -3, closes: 35,
    remote: false, city: 'Brno', country: 'CZ', salary: [2900, 3600, 'EUR', 'MONTH'], stage: 'open',
    intro: ['Every robot that leaves Brno passes our end-of-line test. You own that test and the quality of the parts our suppliers send us.'],
    does: ['Run incoming inspection for motors, batteries and sensors, and settle deviations with suppliers.', 'Keep the end-of-line test current as the robot changes.', 'Lead the root cause analysis when a robot fails at a customer, with field service.'],
    brings: ['Three years or more in quality engineering, in electronics or automotive.', 'Experience with 8D and FMEA.', 'Czech and English.'],
    offer: '€2,900 to €3,600 a month, 25 days of holiday, a meal allowance and a yearly bonus.',
    hiring: 'A call with Jonas, then an interview on the line with Jonas and our head of quality. We decide within two weeks.' },
  { id: 'supply-chain-analyst', title: 'Supply chain analyst', dept: 'operations', manager: 'jonas', types: ['FULL_TIME'], posted: -40, closes: -1,
    remote: false, city: 'Brno', country: 'CZ', salary: [2600, 3200, 'EUR', 'MONTH'], stage: 'filled',
    intro: ['You plan the parts for 40 robots a month: what to order, when and from whom, so the line never waits and the warehouse stays small.'],
    does: ['Plan materials from the production plan and keep stock at the right level.', 'Track supplier lead times and flag risks early.', 'Report on stock and delivery performance every month.'],
    brings: ['Two years or more in supply chain or production planning.', 'Strong Excel, and some SQL or Power BI.', 'Czech and English.'],
    offer: '€2,600 to €3,200 a month, 25 days of holiday and a meal allowance.',
    hiring: 'A call with Jonas, then a case interview on a planning problem. We decide within two weeks.' },
]

/** The technical writer comes from the ATS: its id, its change date, its HTML and its own apply link, no form. */
const ATS_POSTING = { id: 'technical-writer', title: 'Technical writer', externalId: '4471209',
  html: '<p>We are looking for a technical writer to own the operator manuals and service guides of our robots, 20 hours a week, remote from anywhere in the Czech Republic.</p>'
    + '<h2>What you will do</h2><ul><li>Write and maintain the operator manual, the service guide and the release notes.</li><li>Work with engineering and field service on every release.</li></ul>'
    + '<h2>What you bring</h2><ul><li>Two years or more of technical writing, ideally for hardware.</li><li>Fluent English. Czech is a plus.</li></ul>' }

function description(k: UseCaseKit, p: Posting) {
  const bullet = (text: string) => ({ ...k.block(text), listItem: 'bullet', level: 1 })
  return [
    ...p.intro.map((t) => k.block(t)),
    k.block('What you will do', 'h2'), ...p.does.map(bullet),
    k.block('What you bring', 'h2'), ...p.brings.map(bullet),
    k.block('What we offer', 'h2'), k.block(p.offer),
    k.block('How hiring works', 'h2'), k.block(p.hiring),
  ]
}

function posting(k: UseCaseKit, p: Posting): Doc {
  return {
    _id: p.id, _type: 'jobPosting', title: p.title, slug: slug(p.id), department: { _type: 'reference', _ref: p.dept }, hiringManager: userRef(k, p.manager),
    stage: p.stage, employmentType: p.types, datePosted: k.day(p.posted), validThrough: k.day(p.closes), description: description(k, p),
    remote: p.remote, ...(p.city ? { locality: p.city } : {}), country: p.country,
    ...(p.salary ? { salaryMin: p.salary[0], salaryMax: p.salary[1], salaryCurrency: p.salary[2], salaryUnit: p.salary[3] } : {}),
    seo: { ...(p.meta ? { metaDescription: p.meta } : {}), ...jobPostingSeo(true) },
  }
}

function careersPage(pic: Record<string, ImageValue>): Doc {
  const item = (type: string, key: string, title: string, text: string) => ({ _type: type, _key: key, title, text })
  return { _id: 'careersPage', _type: 'careersPage', heading: 'Build the robots that run Europe\'s warehouses',
    intro: 'We are 180 people in Brno, Rotterdam, Munich and at home, building mobile robots for warehouses and looking after them in nine countries. Every posting lists its salary range and how hiring works.',
    image: pic.hall,
    benefits: [
      item('benefit', 'b1', 'Salary ranges in every posting', 'You know what a role pays before you apply. Ranges are reviewed every January.'),
      item('benefit', 'b2', '25 days of holiday or more', 'Plus public holidays, and 28 days in sales roles.'),
      item('benefit', 'b3', 'Training budget', '€2,000 a year for courses, books and conferences, and two days to spend them.'),
      item('benefit', 'b4', 'Time on the floor', 'Everyone spends a few days a year at a customer warehouse, next to the robots and the people who use them.'),
      item('benefit', 'b5', 'Help with moving', 'For roles in Brno: a relocation budget, a month of housing and help with the paperwork.'),
    ],
    hiringSteps: [
      item('hiringStep', 'h1', 'You apply', 'A CV and a few lines on why this role. No cover letter template, no account to create.'),
      item('hiringStep', 'h2', 'The hiring manager answers', 'The person you would work for reads your application and answers within five working days.'),
      item('hiringStep', 'h3', 'A call and one practical step', 'A 30-minute call, then one practical step: a task, a case or a day on site. Paid when it takes more than two hours.'),
      item('hiringStep', 'h4', 'A visit and a decision', 'You meet the team where you would work. We decide within a week and tell you why, either way.'),
    ],
    locations: LOCATIONS.map(([id]) => ({ _type: 'reference', _ref: `location-${id}`, _key: id })),
    faq: [
      { _type: 'question', _key: 'q1', question: 'Can I apply for more than one role?', answer: 'Yes. Apply for each role you want; the hiring managers talk to each other, so you will not hear the same question twice.' },
      { _type: 'question', _key: 'q2', question: 'Do I need to speak Czech?', answer: 'Not in engineering and design, where we work in English. Postings that need a language say so.' },
      { _type: 'question', _key: 'q3', question: 'How long do you keep my application?', answer: 'Six months, as the form says. Then it is deleted with your CV. Write to jobs@example.com to have it deleted sooner.' },
    ],
    seo: { metaDescription: 'Jobs at Fennick Robotics in Brno, Rotterdam, Munich and remote. Every posting lists its salary range and how hiring works.' },
  }
}

/** Applications as the posting pages sent them, then triaged by the hiring managers. */
const APPLICATIONS: { posting: string; name: string; email: string; portfolio?: string; letter: string; status: string; hoursAgo: number; assignee: PersonKey; followUp?: number; note?: string }[] = [
  { posting: 'robotics-software-engineer', name: 'Tereza Malá', email: 'tereza.mala@example.com', portfolio: 'https://www.example.com/tereza',
    letter: 'I have spent four years on route planning for agricultural robots and would like to move to warehouses, where the floor is flat and the maps are known.',
    status: 'interview', hoursAgo: 140, assignee: 'elif', followUp: 2, note: 'Strong on planning. First interview with Elif and one engineer, Tuesday at 14:00.' },
  { posting: 'robotics-software-engineer', name: 'Jakub Horák', email: 'jakub.horak@example.com',
    letter: 'I maintain the motion planner of an open-source ROS 2 project and have run fleets of 40 robots in simulation.',
    status: 'in_progress', hoursAgo: 70, assignee: 'elif', followUp: 1 },
  { posting: 'embedded-firmware-engineer', name: 'Lucie Novotná', email: 'l.novotna@example.com', portfolio: 'https://www.example.com/in/lucie',
    letter: 'Firmware for motor controllers is what I have done for six years, most recently on STM32 with a safety certification.',
    status: 'in_progress', hoursAgo: 50, assignee: 'elif', followUp: 3, note: 'Has taken a controller through IEC 61508. Ask about the SIL level in the call.' },
  { posting: 'field-service-technician', name: 'Daan Bakker', email: 'daan.bakker@example.com',
    letter: 'I service conveyor systems in Rotterdam warehouses today and hold a VCA certificate. Night shifts are no problem.',
    status: 'interview', hoursAgo: 96, assignee: 'jonas', followUp: 1, note: 'Day on site with our technician booked for Thursday, at the customer in Venlo.' },
  { posting: 'product-designer', name: 'Sofia Lindgren', email: 'sofia.lindgren@example.com', portfolio: 'https://www.example.com/sofia-portfolio',
    letter: 'I designed the touch screens of a forklift fleet system and tested them with operators wearing gloves.',
    status: 'in_progress', hoursAgo: 30, assignee: 'amara', followUp: 3 },
  { posting: 'sales-engineer-dach', name: 'Moritz Albers', email: 'moritz.albers@example.com', portfolio: 'https://www.example.com/in/moritz',
    letter: 'Eight years selling intralogistics to German retailers, the last three as a sales engineer for shuttle systems.',
    status: 'in_progress', hoursAgo: 120, assignee: 'kenji', followUp: -1, note: 'Good case interview. Waiting for his salary expectations before we make an offer.' },
  { posting: 'manufacturing-intern', name: 'Eliška Pokorná', email: 'eliska.pokorna@example.com',
    letter: 'I study mechatronics at the technical university in Brno and would like to spend three months on your assembly line.',
    status: 'in_progress', hoursAgo: 6, assignee: 'jonas', followUp: 3 },
  { posting: 'supply-chain-analyst', name: 'Petr Svoboda', email: 'petr.svoboda@example.com',
    letter: 'I plan materials for a maker of electric bikes in Olomouc and would like to work closer to engineering.',
    status: 'closed', hoursAgo: 410, assignee: 'jonas', note: 'We hired another candidate. Told Petr by email on Monday and thanked him.' },
]

const ascii = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')

export const careers: UseCase = {
  key: 'careers', case: 'careers', name: 'Careers site',
  summary: 'Fennick Robotics, a maker of warehouse robots: job postings with JobPosting markup and closing dates, departments and locations, an application form with a private CV, applications triaged by the hiring managers, automations that close postings and route applications, and the hiring team\'s discussions and notes.',
  private: false,
  modules: ['forms', 'automations', 'workspace.comments', 'workspace.discussions', 'workspace.notes', 'ai'],
  plugins: ['seo.images'],
  pins: ['submissions', 'notes'],
  members: { mira: 'editor', elif: 'editor', jonas: 'editor', amara: 'editor', kenji: 'editor', leo: 'contributor', priya: 'admin' },
  settings: {
    timeZone: TZ,
    sites: [{ id: 'main', name: SITE, url: 'https://www.example.com' }],
    i18n: {
      languages: [{ id: 'en', tag: 'en-GB', title: 'English', nativeName: 'English', enabled: true }],
      defaultLanguage: 'en',
      routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
      permalinks: { jobPosting: { pattern: '/careers/{slug}', archive: true }, department: { pattern: '/careers/teams/{slug}' }, location: { pattern: '/careers/locations/{slug}' } },
    },
  },
  async seed(k) {
    k.schema(CAREERS_SCHEMA)
    // As the careers guide sets it: kept as long as the consent text says, and no applicant data in the emails.
    k.formSettings('jobApplication', { retentionDays: 180, notify: { emails: ['jobs@example.com'], includeData: false }, rateLimit: { perMinute: 5, perHour: 60 },
      statuses: [
        { value: 'new', title: { en: 'New' }, color: 'blue' },
        { value: 'in_progress', title: { en: 'In review' }, color: 'amber' },
        { value: 'interview', title: { en: 'Interview' }, color: 'violet' },
        { value: 'closed', title: { en: 'Closed' }, color: 'green' },
        { value: 'spam', title: { en: 'Spam' }, color: 'gray' },
      ] })
    const pic = await k.pictures(PICTURES)

    // The company: departments with their leads, the places people work, and the employer of the JobPosting markup.
    k.publish([
      ...DEPARTMENTS.map(([id, title, lead, intro]): Doc => ({ _id: id, _type: 'department', title, slug: slug(id), lead: userRef(k, lead), intro })),
      ...LOCATIONS.map(([id, title, kind, city, country, address, teamSize, p, intro]): Doc => ({ _id: `location-${id}`, _type: 'location', title, slug: slug(id), kind,
        ...(city ? { city } : {}), ...(country ? { country } : {}), ...(address ? { address } : {}), teamSize, intro, photo: pic[p] })),
      { _id: 'siteSettings', _type: 'siteSettings', siteName: SITE,
        seo: { siteName: SITE, kind: 'organization', legalName: 'Fennick Robotics s.r.o.', email: 'jobs@example.com', logo: pic.logo, image: pic.hall,
          description: 'Mobile robots for warehouses, built in Brno and looked after in nine countries. Open positions in engineering, field service, design, sales and operations.' } },
    ], 'priya')

    // The postings, written and published by the talent partner; the technical writer comes from the ATS.
    k.publish([
      ...POSTINGS.map((p) => posting(k, p)),
      { _id: ATS_POSTING.id, _type: 'jobPosting', title: ATS_POSTING.title, slug: slug(ATS_POSTING.id), department: { _type: 'reference', _ref: 'engineering' }, hiringManager: userRef(k, 'elif'),
        stage: 'open', employmentType: ['PART_TIME'], datePosted: k.day(-4), validThrough: k.day(28), remote: true, country: 'CZ',
        applyUrl: `https://jobs.example.com/fennick-robotics/${ATS_POSTING.externalId}`, externalId: ATS_POSTING.externalId, atsUpdatedAt: k.at(-4, 9), atsContent: ATS_POSTING.html,
        seo: jobPostingSeo(false) },
    ], 'mira')
    k.publish([careersPage(pic)], 'mira')

    // Applications through the real intake, with a PDF CV each, then triaged by the hiring managers.
    await k.submissions('jobApplication', APPLICATIONS.map((a) => ({
      page: `/careers/${a.posting}`, formTitle: 'Apply for this job', status: a.status, hoursAgo: a.hoursAgo, assignee: a.assignee, followUp: a.followUp, note: a.note,
      fields: { posting: a.posting, name: a.name, email: a.email, ...(a.portfolio ? { portfolio: a.portfolio } : {}), coverLetter: a.letter },
      file: { field: 'cv', name: `${ascii(a.name).toLowerCase().replace(/ /g, '-')}-cv.pdf`, title: `Curriculum vitae: ${ascii(a.name)}` },
    })))

    // The two automations, switched on after the applications above (they were assigned by hand), so the seed starts no
    // run. Enabling marks closing dates that already passed as done: only postings that close from now on go offline.
    if (k.enabled('automations')) {
      const auto = automations(k.app)
      auto.save(k.ctx, EXPIRY as never)
      auto.save(k.ctx, TO_MANAGER as never)
      auto.enable(k.ctx, EXPIRY.id)
      auto.enable(k.ctx, TO_MANAGER.id)
      // Test runs: what each automation does, step by step, on a real posting and a real application.
      const tereza = ([...k.app.store.load(k.ctx.ds).values()] as Doc[]).find((d) => d._type === 'jobApplication' && d.name === 'Tereza Malá')
      await auto.dryRun(k.ctx, EXPIRY.id, { documentId: 'supply-chain-analyst' })
      if (tereza) await auto.dryRun(k.ctx, TO_MANAGER.id, { documentId: tereza._id })
    }

    // The posting that closed yesterday: its date passed before the automation was on, so Mira takes it offline.
    k.actions([{ actionType: 'unpublish', id: 'supply-chain-analyst' }], 'mira')

    // Work in progress: a posting Leo drafted for review, and a closing date Mira is moving.
    k.draft([posting(k, { id: 'service-desk-coordinator', title: 'Service desk coordinator', dept: 'field-service', manager: 'jonas', types: ['FULL_TIME'], posted: 0, closes: 40,
      remote: false, city: 'Rotterdam', country: 'NL', salary: [3200, 3800, 'EUR', 'MONTH'], stage: 'open',
      intro: ['When a robot stops at a customer site, the call comes to you. You find out what happened, send the right technician with the right parts, and keep the customer informed until it runs again.'],
      does: ['Take fault calls and emails from customers in English, Dutch and German.', 'Plan the technicians\' visits and the spare parts they take.', 'Keep the service records complete, so the next visit starts where the last one ended.'],
      brings: ['Two years or more in a service desk or dispatch role.', 'Dutch and English. German is a plus.', 'Calm on the phone when a warehouse is waiting.'],
      offer: '€3,200 to €3,800 a month, 25 days of holiday and a travel allowance.',
      hiring: 'A call with Jonas, then a morning at the service hub in Rotterdam with the technicians. We decide within a week.' })], 'leo')
    k.actions([{ actionType: 'edit', id: 'product-designer', patch: { set: { validThrough: k.day(17) } } }], 'mira')

    k.structure({ title: 'Careers', items: [
      { kind: 'document', type: 'careersPage', title: 'Careers page', icon: 'layout-template' },
      { kind: 'divider', title: 'Hiring' },
      { kind: 'list', id: 'open-postings', title: 'Open postings', icon: 'briefcase', types: ['jobPosting'], badge: 'count',
        description: 'Postings whose closing date has not passed, closing soonest first.',
        filter: '!defined(validThrough) || validThrough >= string::split(string(now()), "T")[0]', ordering: [{ field: 'validThrough', direction: 'asc' }] },
      { kind: 'type', type: 'jobPosting', title: 'All postings', icon: 'archive', ordering: [{ field: 'datePosted', direction: 'desc' }] },
      { kind: 'group', id: 'by-department', title: 'By department', icon: 'folder', children: [
        { kind: 'dynamic', id: 'departments', source: { query: '*[_type == "department"] | order(title asc){ "value": _id, "title": title }' },
          child: { kind: 'type', type: 'jobPosting', title: '$title', id: 'department-$value', filter: 'department._ref == $value', initialValues: { department: { _type: 'reference', _ref: '$value' } } } },
      ] },
      { kind: 'divider', title: 'Company' },
      { kind: 'type', type: 'department', title: 'Departments', icon: 'users', ordering: [{ field: 'title', direction: 'asc' }] },
      { kind: 'type', type: 'location', title: 'Locations', icon: 'map-pin' },
      { kind: 'document', type: 'siteSettings', title: 'Site settings', icon: 'settings' },
      { kind: 'divider' },
      { kind: 'link', title: 'Careers site', url: 'https://www.example.com/careers', icon: 'globe' },
    ] })
    k.views({
      postings: { type: 'jobPosting', name: 'All postings', kind: 'table', columns: ['department', 'locality', 'country', 'validThrough', 'hiringManager'], sort: [{ field: 'datePosted', dir: 'desc' }], position: 0 },
      'posting-pipeline': { type: 'jobPosting', name: 'Hiring pipeline', kind: 'board', groupBy: 'stage', groupOrder: STAGES.map((s) => s.value), columns: ['department', 'hiringManager', 'validThrough'], sort: [{ field: 'validThrough', dir: 'asc' }] },
      'posting-closing': { type: 'jobPosting', name: 'Closing dates', kind: 'calendar', date: 'validThrough', columns: ['department', 'hiringManager'] },
      'posting-pay': { type: 'jobPosting', name: 'Pay ranges', kind: 'table', columns: ['employmentType', 'salaryMin', 'salaryMax', 'salaryCurrency', 'salaryUnit'], sort: [{ field: 'salaryMax', dir: 'desc' }] },
      'location-gallery': { type: 'location', name: 'Gallery', kind: 'gallery', cover: 'photo', cardSize: 'medium', columns: ['kind', 'country', 'teamSize'] },
    }, { jobPosting: { description: 'Open and closed positions. A posting goes offline the day after its closing date; applications arrive in Submissions › Job applications.' } })

    k.comment('product-designer', [
      { by: 'amara', body: '@admin the range ends at 82k, below what we offered the last two designers. Can we go to 88k before Mira shares it on LinkedIn?', field: 'salaryMax' },
      { by: 'mira', body: 'I asked finance this morning. I also moved the closing date by a week in the draft, so the new range gets its time online.' },
    ])
    k.comment('supply-chain-analyst', [
      { by: 'mira', body: 'Closed yesterday and filled. The expiry automation went on today and leaves dates that had already passed alone, so I took this one offline by hand. From now on postings go offline the day after they close.' },
    ])
    k.askReview('leo', { id: 'service-desk-coordinator', type: 'jobPosting', title: 'Service desk coordinator' }, 'A first draft for Jonas\'s new role in Rotterdam. Is the salary range what we agreed?')
    k.instruction({ slug: 'job-ad-voice', title: 'How we write job postings', appliesTo: { types: ['jobPosting'] },
      description: 'Voice and structure of job postings.',
      body: 'Write like the hiring manager talking to a candidate. Open with what the work is, then four headings: What you will do, What you bring, What we offer, How hiring works. Short sentences, concrete numbers (team size, fleet size, salary with currency and period). Name the city, or the country for a remote role. Every posting states a salary range unless the ATS owns it. No "rockstar", "ninja" or "fast-paced", no exclamation marks, and no requirement we would not actually check.' })

    // The hiring team's forum and notebook.
    k.discussions({
      categories: [
        { key: 'hiring', name: 'Hiring', description: 'Postings, pay ranges and how we interview.', color: 'blue' },
        { key: 'questions', name: 'Questions', description: 'Ask the talent team anything. Mark the reply that answered you.', color: 'green' },
      ],
      threads: [
        { by: 'mira', title: 'Pay ranges for the January review', category: 'hiring', days: -6, pinned: true, react: ['priya', '👍'],
          body: 'Finance reviews every salary range in January, as the careers page promises. Reply here with the roles where we lost a candidate on pay this year.',
          replies: [['amara', 'Product designer: two candidates said no at 82k. I asked for 88k in a comment on the posting.', -5], ['kenji', 'Sales engineer, DACH is fine: Moritz is inside the range.', -4]] },
        { by: 'jonas', title: 'Can the paid day on site be in Venlo?', category: 'questions', days: -3, answer: 0,
          body: 'Daan\'s paid day with our technician is at the customer in Venlo. The posting says "near Rotterdam". Is that still fine? @mira',
          replies: [['mira', 'Yes, an hour by car counts. I will reword the posting so the next candidate is not surprised.', -3], ['jonas', 'Thanks, I will tell him.', -2]] },
        { by: 'elif', title: 'A take-home task for the firmware role?', category: 'hiring', days: -1,
          body: 'Should the firmware engineer get the paid take-home task of the software role, or is the code review interview enough?',
          replies: [['priya', 'The review is enough. Two steps and a visit, as the posting says: a short process is part of the offer.', -1]] },
      ],
    })
    k.notes({
      notebook: { id: 'notebook-careers-hiring', title: 'Hiring', icon: '🧭', description: 'Interview guides and notes of the hiring team.', by: 'mira' },
      notes: [
        { id: 'note-careers-first-call', by: 'mira', title: 'Interview guide: the first call', icon: '📋', days: -10, pinned: true, links: ['robotics-software-engineer'],
          body: '## Before the call\n\n- Read the CV and the cover letter, and the notes in Submissions.\n- Have the posting open: the salary range and the hiring steps are in it.\n\n## In 30 minutes\n\n1. What the work is, in two minutes.\n2. Their last project: what they did themselves.\n3. The salary range and the start date.\n4. The next step and when they hear from us.\n\n## After the call\n\nWrite two lines in the application\'s note and set the status the same day.' },
        { id: 'note-careers-review-points', by: 'admin', title: 'For the January pay review', icon: '📝', days: -2, visibility: 'personal',
          body: '- Product designer: 88k, as Amara asks\n- Field service: is the on-call allowance enough?\n- Interns: lunch is in the canteen, say so in the posting' },
      ],
    })

    // The dashboard: what the project is, then the hiring at a glance.
    k.dashboard({
      intro: {
        eyebrow: SITE, title: 'The careers site of a robot maker', image: pic.hall.asset._ref, layout: 'image-right',
        body: 'Fennick Robotics builds warehouse robots in Brno and hires across Europe. Its careers site runs on this project: job postings with salary ranges and closing dates, departments, locations and an application form with a private CV.\n\n- **Open a job posting** to see the writing canvas, with hiring, dates and pay in the sidebar.\n- **Submissions** holds the applications, each with its hiring manager.\n- **Discussions** and **Notes** are where the hiring team talks it through.',
        ctas: [{ label: 'Open the job postings', url: 'content/jobPosting' }, { label: 'See the applications', url: 'submissions/jobApplication' }],
      },
      sections: [
        { key: 'hiring', title: 'Hiring', widgets: [
          { key: 'applications', widget: 'submissions', width: 6, title: 'Applications' },
          { key: 'stages', widget: 'query', width: 6, title: 'Postings by hiring stage', settings: { view: 'posting-pipeline', display: 'chart' } },
          { key: 'pipeline', widget: 'view', width: 12, title: 'Hiring pipeline', settings: { view: 'posting-pipeline' } },
        ] },
        { key: 'week', title: 'Closing soon', widgets: [
          { key: 'closing', widget: 'view', width: 8, title: 'Closing dates', settings: { view: 'posting-closing' } },
          { key: 'comments', widget: 'comments-for-you', width: 4 },
        ] },
      ],
    })
  },
}
