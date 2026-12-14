// WS-G (0.15), TES-431: the demo's website forms and their submissions. Each form is its own
// private type (`defineForm` sets `visibility: 'private'`) with its own fields, rules and settings; the submissions are
// ordinary private documents in production that the team reads in Submissions. examples/next-site/lib/forms.ts has the
// same defineForm calls (test/skills.test.ts checks that `separe schema diff` against the seeded project is empty).
//
// Seven forms show the field kinds and options a form has: text, email, phone, URL, number, date, select, a
// multi-select (an array of strings with a list), a file upload, a reference to the page's document (TES-566: the event
// registration names its event), a consent checkbox whose text is stored, a read-only
// internal note, site scoping, retention, notifications, rate limits and allowed origins. The submissions go through the
// real intake (validation, consent, _submission metadata, hashed IP) and are then spread over the last five weeks and
// every submission status (system metadata, the same write as a status change in Submissions).
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { TypeDef } from '../../schema/types.ts'
import { personOf, resolveAccess } from '../../auth/permissions.ts'
import { submitForm } from '../../forms/submit.ts'
import { commitPrivate } from '../../forms/retention.ts'
import { defineForm } from '../../../sdk/forms.js'
import type { FormSettings } from '../../forms/settings.ts'
import { seedClientDetails, submissionRef } from '../../client-details/record.ts' // TES-700

/** The submission statuses of most demo forms (the consultation form has its own). */
export const DEMO_STATUSES = [
  { value: 'new', title: { en: 'New' }, color: 'blue' },
  { value: 'in_progress', title: { en: 'In progress' }, color: 'amber' },
  { value: 'resolved', title: { en: 'Resolved' }, color: 'green' },
  { value: 'spam', title: { en: 'Spam' }, color: 'gray' },
]
const CONSENT = 'I agree that my details are stored to answer my request (see the privacy policy).'
const INTERNAL_NOTE = { name: 'internalNote', type: 'text', title: 'Internal note', readOnly: true, description: 'For the team; never accepted from the form.' }
export const NEWSLETTER_TOPICS = ['Product news', 'Guides and tutorials', 'Events', 'Case studies']
export const QUOTE_SERVICES = ['Web design', 'Development', 'E-shop', 'SEO', 'Content', 'Hosting and care']
export const QUOTE_BUDGETS = ['Under €5,000', '€5,000–15,000', '€15,000–50,000', 'Over €50,000']

export const DEMO_CONTACT = defineForm({
  name: 'contact', title: 'Contact requests', icon: 'inbox', siteScoped: true,
  description: 'The "Get in touch" form: a name, an email, an optional phone and the message (personal data).',
  fields: [
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'phone', type: 'phone', title: 'Phone' },
    { name: 'message', type: 'text', title: 'Message', required: true, max: 5000 },
    { name: 'consent', type: 'boolean', title: CONSENT, consent: true },
    INTERNAL_NOTE,
  ],
})

export const DEMO_CONSULTATION = defineForm({
  name: 'consultation', title: 'Consultation requests', icon: 'calendar', siteScoped: true,
  description: 'The "Book a consultation" form, with a topic, a preferred date and an optional brief (personal data).',
  fields: [
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'phone', type: 'phone', title: 'Phone' },
    { name: 'company', type: 'string', title: 'Company', max: 200 },
    { name: 'topic', type: 'select', title: 'Topic', required: true, options: ['Website', 'E-shop', 'Integration', 'Something else'] },
    { name: 'preferredDate', type: 'date', title: 'Preferred date' },
    { name: 'message', type: 'text', title: 'What should we prepare?', max: 5000 },
    { name: 'attachment', type: 'file', title: 'Brief', description: 'A brief or a sketch (PDF or image, up to 10 MB).' },
    { name: 'consent', type: 'boolean', title: CONSENT, consent: true },
    INTERNAL_NOTE,
  ],
  maxFileMb: 10, accept: 'image/*,application/pdf', maxFiles: 1,
  studioCreate: true, // TES-826: a booking taken by phone is added by hand (project admins, Submissions › New)
})

export const DEMO_METROLOGY_ORDER = defineForm({
  name: 'metrologyOrder', title: 'Metrology orders', icon: 'gauge', siteScoped: true,
  description: 'Calibration orders: instruments, quantity and pickup (company data and a contact person).',
  fields: [
    { name: 'company', type: 'string', title: 'Company', required: true, max: 200 },
    { name: 'name', type: 'string', title: 'Contact person', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'phone', type: 'phone', title: 'Phone', required: true },
    { name: 'instrument', type: 'select', title: 'Instrument', required: true, options: ['Torque wrench', 'Pressure gauge', 'Caliper', 'Thermometer', 'Other'] },
    { name: 'quantity', type: 'number', title: 'Quantity', required: true, min: 1, max: 500 },
    { name: 'pickupDate', type: 'date', title: 'Pickup date' },
    { name: 'notes', type: 'text', title: 'Notes', max: 2000 },
    { name: 'consent', type: 'boolean', title: CONSENT, consent: true },
    INTERNAL_NOTE,
  ],
})

// Four more forms with ordinary private submissions.
export const DEMO_NEWSLETTER = defineForm({
  name: 'newsletter', title: 'Newsletter signups', icon: 'mail', siteScoped: true,
  description: 'The "Get new posts by email" form on both sites: an email, an optional first name, the topics (several) and how often.',
  fields: [
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'name', type: 'string', title: 'First name', max: 100 },
    // A multi-select: an array of strings with a list (checkboxes on the website; repeated inputs send several values).
    { name: 'topics', type: 'array', title: 'Topics', description: 'One or more of the list.', of: [{ type: 'string' }], options: { list: NEWSLETTER_TOPICS },
      validation: { required: true } },
    { name: 'frequency', type: 'select', title: 'How often', options: ['Every new post', 'Weekly digest', 'Monthly digest'] },
    { name: 'consent', type: 'boolean', title: 'Send me the Separe newsletter by email. I can unsubscribe at any time with the link in every email.', consent: true },
    INTERNAL_NOTE,
  ],
  preview: { select: { title: 'email', subtitle: 'name' } },
})

export const DEMO_JOB_APPLICATION = defineForm({
  name: 'jobApplication', title: 'Job applications', icon: 'briefcase', siteScoped: true,
  description: 'The application form on About › Careers › Open positions: the position, a portfolio link, a cover letter and a CV (PDF).',
  fields: [
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'phone', type: 'phone', title: 'Phone' },
    { name: 'position', type: 'select', title: 'Position', required: true, options: ['Content designer', 'Frontend developer', 'Open application'] },
    { name: 'portfolio', type: 'url', title: 'Portfolio or LinkedIn' },
    { name: 'startDate', type: 'date', title: 'Earliest start' },
    { name: 'coverLetter', type: 'text', title: 'Cover letter', required: true, max: 5000 },
    { name: 'cv', type: 'file', title: 'CV', description: 'A PDF, up to 5 MB.' },
    { name: 'consent', type: 'boolean', title: 'I agree that my application is kept for six months and then deleted.', consent: true },
    INTERNAL_NOTE,
  ],
  maxFileMb: 5, accept: 'application/pdf', maxFiles: 1,
})

export const DEMO_EVENT_REGISTRATION = defineForm({
  name: 'eventRegistration', title: 'Event registrations', icon: 'ticket', siteScoped: true,
  description: 'Registrations for Content Summit 2026: the event (a reference the page fills in), the ticket, the day, guests and dietary requirements.',
  fields: [
    // TES-566: the event page sends its own id in a hidden input; Separe checks it names a published event page.
    { name: 'event', type: 'reference', title: 'Event', to: 'fieldShowcase', required: true },
    { name: 'name', type: 'string', title: 'Name', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'company', type: 'string', title: 'Company', max: 200 },
    { name: 'ticket', type: 'select', title: 'Ticket', required: true, options: ['Standard', 'Student', 'Workshop day'] },
    { name: 'day', type: 'date', title: 'Day', required: true, description: 'Talks on 3 December 2026, workshops on 4 December.' },
    { name: 'guests', type: 'number', title: 'Guests', description: 'People coming with you.', min: 0, max: 3 },
    { name: 'dietary', type: 'select', title: 'Dietary requirements', options: ['None', 'Vegetarian', 'Vegan', 'Gluten-free', 'Other (tell us below)'] },
    { name: 'notes', type: 'text', title: 'Anything else we should know?', max: 2000 },
    { name: 'consent', type: 'boolean', title: 'I agree that my details are stored to organise the event and deleted after it.', consent: true },
    INTERNAL_NOTE,
  ],
})

export const DEMO_QUOTE_REQUEST = defineForm({
  name: 'quoteRequest', title: 'Quote requests', icon: 'receipt', siteScoped: true,
  description: 'The "Request a quote" form on the services pages: the company, the services (several), a budget range, a deadline and the brief.',
  fields: [
    { name: 'company', type: 'string', title: 'Company', required: true, max: 200 },
    { name: 'name', type: 'string', title: 'Contact person', required: true, max: 200 },
    { name: 'email', type: 'email', title: 'Email', required: true },
    { name: 'phone', type: 'phone', title: 'Phone' },
    { name: 'services', type: 'array', title: 'Services', description: 'One or more of the list.', of: [{ type: 'string' }], options: { list: QUOTE_SERVICES },
      validation: { required: true } },
    { name: 'budget', type: 'select', title: 'Budget', required: true, options: QUOTE_BUDGETS },
    { name: 'deadline', type: 'date', title: 'Deadline' },
    { name: 'message', type: 'text', title: 'About the project', required: true, max: 5000 },
    { name: 'consent', type: 'boolean', title: CONSENT, consent: true },
    INTERNAL_NOTE,
  ],
})

/** The demo's form types, in the Submissions screen's order. */
export const DEMO_FORM_TYPES = [DEMO_CONTACT, DEMO_CONSULTATION, DEMO_METROLOGY_ORDER, DEMO_NEWSLETTER, DEMO_JOB_APPLICATION, DEMO_EVENT_REGISTRATION,
  DEMO_QUOTE_REQUEST] as unknown as TypeDef[]
/** Their names (the write-only forms token may create them; the Demo agent and the Form export token may read them). */
export const DEMO_FORMS = DEMO_FORM_TYPES.map((t) => t.name)

/** 0.17: the demo forms' operational settings (project settings, edited in the Studio; not part of the schema). */
export const DEMO_FORM_SETTINGS: Record<string, FormSettings> = {
  contact: { statuses: DEMO_STATUSES, notify: { emails: ['sales@example.com'], webhook: true }, retentionDays: 365, rateLimit: { perMinute: 5, perHour: 50 } },
  consultation: {
    statuses: [
      { value: 'new', title: { en: 'New' }, color: 'blue' },
      { value: 'scheduled', title: { en: 'Scheduled' }, color: 'violet' },
      { value: 'done', title: { en: 'Done' }, color: 'green' },
      { value: 'spam', title: { en: 'Spam' }, color: 'gray' },
    ],
    notify: { emails: ['sales@example.com'], webhook: true }, retentionDays: 365,
  },
  metrologyOrder: { statuses: DEMO_STATUSES, notify: { emails: ['lab@example.com'] }, retentionDays: 730 },
  // The notification says that someone signed up, without their data (includeData: false); kept until they unsubscribe.
  newsletter: { statuses: DEMO_STATUSES, notify: { emails: ['marketing@example.com'], webhook: false, includeData: false }, retentionDays: 1095, rateLimit: { perMinute: 3, perHour: 20 } },
  jobApplication: { statuses: DEMO_STATUSES, notify: { emails: ['jobs@example.com'], webhook: false }, retentionDays: 180, rateLimit: { perMinute: 2, perHour: 10 } },
  eventRegistration: { statuses: DEMO_STATUSES, notify: { emails: ['events@example.com'], webhook: true }, retentionDays: 90 },
  // Only the two demo websites may post it from a browser (servers and the Studio's test submissions are not affected).
  quoteRequest: { statuses: DEMO_STATUSES, notify: { emails: ['sales@example.com'], webhook: true }, retentionDays: 365, origins: ['http://localhost:3000', 'http://blog.localhost:3000'] },
}

/** One seeded submission: who sent it from which page, its status in the Submissions screen and when it arrived. */
export interface DemoSubmission {
  type: string
  /** The heading shown above the form (`_formTitle`). */
  formTitle: string
  page: string
  site: 'main' | 'blog'
  status: string
  /** Hours before the seed. */
  hoursAgo: number
  /** The form's fields (the consent checkbox is ticked for all). Dates as `+N` are N days after the seed. */
  fields: Record<string, unknown>
  /** An uploaded PDF: the field, its file name and the line printed on it. */
  file?: { field: string; name: string; text: string }
}

const sub = (type: string, formTitle: string, page: string, site: 'main' | 'blog', status: string, hoursAgo: number, fields: Record<string, unknown>, file?: DemoSubmission['file']): DemoSubmission =>
  ({ type, formTitle, page, site, status, hoursAgo, fields, ...(file ? { file } : {}) })
const contact = (status: string, h: number, f: Record<string, unknown>, page = '/contact', site: 'main' | 'blog' = 'main', title = 'Get in touch') => sub('contact', title, page, site, status, h, f)
const consult = (status: string, h: number, f: Record<string, unknown>, file?: DemoSubmission['file']) => sub('consultation', 'Book a consultation', '/services/consultation', 'main', status, h, f, file)
const order = (status: string, h: number, f: Record<string, unknown>) => sub('metrologyOrder', 'Order a calibration', '/services/metrology', 'main', status, h, f)
const signup = (status: string, h: number, site: 'main' | 'blog', page: string, f: Record<string, unknown>) => sub('newsletter', 'Get new posts by email', page, site, status, h, f)
const apply = (status: string, h: number, f: Record<string, unknown>, file?: DemoSubmission['file']) => sub('jobApplication', 'Apply for a position', '/about/careers/open-positions', 'main', status, h, f, file)
const register = (status: string, h: number, f: Record<string, unknown>) => sub('eventRegistration', 'Register for Content Summit 2026', '/events/content-summit-2026', 'main', status, h, { event: 'field-showcase', ...f })
const quote = (status: string, h: number, page: string, f: Record<string, unknown>) => sub('quoteRequest', 'Request a quote', page, 'main', status, h, f)

/** 45 submissions: 4 to 8 per form, each form with submissions in every one of its statuses, one or two of them spam. */
export const DEMO_SUBMISSIONS: DemoSubmission[] = [
  // Contact requests: 3 new, 1 in progress, 2 resolved, 2 spam.
  contact('new', 2, { name: 'Katarina Bielik', email: 'katarina@bielik.test', phone: '+421 905 555 019', message: 'Is a German version of your site coming soon? Most of our customers are in Vienna, and we would like to send them a link in German.' }),
  contact('new', 5, { name: 'Jana Novak', email: 'jana.novak@example.com', message: 'Hi, could you send me a quote for a new company website? We need it by March.' }),
  contact('new', 30, { name: 'Lucia Horvath', email: 'lucia@example.org', message: 'Love your blog. Are you open to guest posts? I write about accessibility for small teams.' }, '/contact', 'blog', 'Write to the editors'),
  contact('in_progress', 52, { name: 'Peter Smith', email: 'peter@acme.test', phone: '+44 20 7946 0958', message: 'Following up on our call: please share the proposal with my colleague as well.' }),
  contact('spam', 75, { name: 'cheap-followers', email: 'cheap-followers@spam.test', message: 'Buy 10,000 followers today!!!' }),
  contact('resolved', 230, { name: 'Martin Blue', email: 'martin@example.com', message: 'Rating: 4/5. The checkout could be faster.' }, '/survey', 'main', 'How did we do?'),
  contact('spam', 320, { name: 'SEO Boost', email: 'seo-boost@spam.test', message: 'We can get your site to #1 on Google in 7 days. Reply now for a free audit!!!' }),
  contact('resolved', 400, { name: 'Tom Hughes', email: 'tom@hughes.test', message: 'A small typo in the second paragraph of "Hello world": "teh" instead of "the". Thanks for the posts!' }, '/blog/hello-world', 'blog', 'Write to the editors'),
  // Consultation requests (own statuses): 2 new, 1 scheduled, 1 done, 1 spam. One sent a brief (a PDF).
  consult('new', 9, { name: 'Marek Dvorak', email: 'marek@tatra-outdoor.test', phone: '+421 911 222 333', company: 'Tatra Outdoor', topic: 'E-shop', preferredDate: '+6',
    message: 'We are moving our shop to three languages and would like to talk about the content model first. The brief is attached.' },
  { field: 'attachment', name: 'tatra-outdoor-brief.pdf', text: 'Tatra Outdoor: brief for a multilingual shop' }),
  consult('new', 20, { name: 'Eva Green', email: 'eva@studio.test', company: 'Green Studio', topic: 'E-shop', preferredDate: '+2', message: 'Can we book a 30 minute consultation next week?' }),
  consult('scheduled', 98, { name: 'Ondrej Maly', email: 'ondrej@example.com', topic: 'Integration', preferredDate: '+3', message: 'We need our ERP connected to the shop.' }),
  consult('spam', 150, { name: 'Prize Desk', email: 'win-a-prize@spam.test', topic: 'Something else', message: 'Congratulations! You have won a phone. Click the link to claim it.' }),
  consult('done', 300, { name: 'Anna Kowalska', email: 'anna@cafe-lumen.test', company: 'Café Lumen', topic: 'Website', message: 'A refresh of our café website, with a menu the staff can edit.' }),
  // Metrology orders: 1 new, 1 in progress, 1 resolved, 1 spam.
  order('new', 26, { company: 'Factory Ltd.', name: 'Orders', email: 'orders@factory.test', phone: '+421 2 1234 5678', instrument: 'Torque wrench', quantity: 12, pickupDate: '+4', notes: 'Pickup in Bratislava.' }),
  order('in_progress', 60, { company: 'Precision Parts s.r.o.', name: 'Lenka Hruba', email: 'lenka.hruba@precision.test', phone: '+421 2 4455 6677', instrument: 'Caliper', quantity: 40, pickupDate: '+2',
    notes: 'Forty digital calipers from the quality lab. Please confirm the price per piece.' }),
  order('spam', 200, { company: 'Best Deals', name: 'Best Deals', email: 'bulk-deals@spam.test', phone: '+1 555 0100', instrument: 'Other', quantity: 500, notes: 'Cheap calibration certificates, no instrument needed.' }),
  order('resolved', 500, { company: 'Workshop Kral', name: 'Tomas Kral', email: 'tomas@workshop.test', phone: '+421 903 123 456', instrument: 'Pressure gauge', quantity: 2, notes: 'Certificate needed.' }),
  // Newsletter signups on both sites: 3 new, 1 in progress, 3 resolved, 1 spam.
  signup('new', 1, 'blog', '/blog/hello-world', { email: 'nina.fischer@example.com', name: 'Nina', topics: ['Product news', 'Guides and tutorials'], frequency: 'Weekly digest' }),
  signup('new', 7, 'blog', '/blog', { email: 'ola@example.org', topics: ['Guides and tutorials'], frequency: 'Every new post' }),
  signup('new', 14, 'main', '/', { email: 'david.cho@example.com', name: 'David', topics: ['Events'], frequency: 'Monthly digest' }),
  signup('in_progress', 40, 'blog', '/blog/readable-type-for-long-articles', { email: 'p.varga@example.com', name: 'Pavol', topics: ['Guides and tutorials', 'Case studies'], frequency: 'Weekly digest' }),
  signup('spam', 90, 'blog', '/blog', { email: 'casino-bonus@spam.test', name: 'Bonus', topics: NEWSLETTER_TOPICS, frequency: 'Every new post' }),
  signup('resolved', 120, 'main', '/about', { email: 'marta@studio-north.test', name: 'Marta', topics: ['Product news', 'Events', 'Case studies'], frequency: 'Monthly digest' }),
  signup('resolved', 260, 'blog', '/blog', { email: 'jakub.horak@example.com', name: 'Jakub', topics: ['Product news'], frequency: 'Every new post' }),
  signup('resolved', 610, 'main', '/', { email: 'linda@example.net', topics: ['Case studies'], frequency: 'Monthly digest' }),
  // Job applications: 2 new (with a CV), 2 in progress, 1 resolved, 1 spam.
  apply('new', 3, { name: 'Sofia Rossi', email: 'sofia.rossi@example.com', phone: '+39 333 123 4567', position: 'Content designer', portfolio: 'https://sofiarossi.example.com', startDate: '+30',
    coverLetter: 'I have spent five years writing and structuring content for a publisher\'s websites, and I would love to do it for a team that builds the tools too. My portfolio has three content models I designed.' },
  { field: 'cv', name: 'sofia-rossi-cv.pdf', text: 'Sofia Rossi: CV' }),
  apply('new', 22, { name: 'Jan Kral', email: 'jan.kral@example.com', position: 'Frontend developer', portfolio: 'https://github.com/jankral-example', startDate: '+60',
    coverLetter: 'Frontend developer with four years of React and Next.js. I care about fast, accessible pages and have shipped two multilingual sites.' },
  { field: 'cv', name: 'jan-kral-cv.pdf', text: 'Jan Kral: CV' }),
  apply('in_progress', 80, { name: 'Emma Walsh', email: 'emma.walsh@example.org', phone: '+353 87 123 4567', position: 'Content designer', portfolio: 'https://www.linkedin.com/in/emma-walsh-example', startDate: '+14',
    coverLetter: 'I lead the content design of a city council website today and want to work closer to the product. Happy to share writing samples.' }),
  apply('in_progress', 170, { name: 'Milan Petrovic', email: 'milan@example.com', position: 'Open application',
    coverLetter: 'I am a designer who writes. No position fits exactly, but your handbook reads like a team I would like to join.' }),
  apply('spam', 140, { name: 'Recruit Bot', email: 'jobs-offer@spam.test', position: 'Open application', coverLetter: 'We offer 500 pre-screened candidates for a small fee. Visit our site.' }),
  apply('resolved', 520, { name: 'Chloe Martin', email: 'chloe.martin@example.com', position: 'Frontend developer', portfolio: 'https://chloemartin.example.com',
    coverLetter: 'I build design systems in React and TypeScript and would like to bring that to a CMS.' }),
  // Event registrations: 3 new, 1 in progress, 3 resolved, 1 spam.
  register('new', 4, { name: 'Laura Meier', email: 'laura.meier@example.com', company: 'Meier Media', ticket: 'Standard', day: '2026-12-03', guests: 1, dietary: 'Vegetarian' }),
  register('new', 11, { name: 'Tomas Novotny', email: 'tomas.novotny@example.com', ticket: 'Workshop day', day: '2026-12-04', guests: 0, dietary: 'None' }),
  register('new', 33, { name: 'Iveta Bartova', email: 'iveta@uni.test', company: 'Comenius University', ticket: 'Student', day: '2026-12-03', guests: 0, dietary: 'Vegan',
    notes: 'I use a wheelchair. Is the main hall step-free?' }),
  register('in_progress', 70, { name: 'Robert Lang', email: 'robert.lang@northwind.test', company: 'Northwind Traders', ticket: 'Standard', day: '2026-12-03', guests: 3, dietary: 'Other (tell us below)',
    notes: 'One of us is allergic to nuts. Can we get one invoice for all four tickets?' }),
  register('spam', 100, { name: 'Free Tickets', email: 'free-tickets@spam.test', ticket: 'Standard', day: '2026-12-03', guests: 3, notes: 'Resell your tickets with us at three times the price!' }),
  register('resolved', 190, { name: 'Hana Kim', email: 'hana.kim@example.com', ticket: 'Standard', day: '2026-12-03', guests: 0, dietary: 'Gluten-free' }),
  register('resolved', 260, { name: 'Peter Smith', email: 'peter@acme.test', company: 'Acme Trading', ticket: 'Workshop day', day: '2026-12-04', guests: 1, dietary: 'None' }),
  register('resolved', 410, { name: 'Olga Ivanova', email: 'olga@example.org', ticket: 'Student', day: '2026-12-03', guests: 0, dietary: 'None' }),
  // Quote requests: 2 new, 2 in progress, 1 resolved, 1 spam.
  quote('new', 6, '/services/web-design', { company: 'Novak & Partners', name: 'Jana Novak', email: 'jana.novak@example.com', phone: '+421 2 5566 7788', services: ['Web design', 'Development', 'Content'],
    budget: '€15,000–50,000', deadline: '+100', message: 'A new website for our law and tax practice, in English and German, live by March. Six people, today a one-page site from 2019.' }),
  quote('new', 28, '/services/web-design', { company: 'Hotel Zuberec', name: 'Marian Sedlak', email: 'marian@hotel-zuberec.test', services: ['Web design', 'SEO'], budget: '€5,000–15,000', deadline: '+60',
    message: 'A new hotel website with booking links and a section for seasonal offers that we can edit ourselves.' }),
  quote('spam', 50, '/services', { company: 'Crypto Growth', name: 'Max Profit', email: 'max@crypto.test', services: ['SEO'], budget: 'Over €50,000', message: 'Invest in our token and get your website for free!!!' }),
  quote('in_progress', 90, '/services/web-design', { company: 'Tatra Outdoor', name: 'Marek Dvorak', email: 'marek@tatra-outdoor.test', phone: '+421 911 222 333', services: ['E-shop', 'Development', 'Content'],
    budget: 'Over €50,000', deadline: '+150', message: 'A multilingual shop (English, German, Czech) for outdoor gear, about 2,000 products.' }),
  quote('in_progress', 160, '/services/content-strategy', { company: 'Trnava City Library', name: 'Eva Bellova', email: 'eva.bellova@library.test', services: ['Content', 'Hosting and care'], budget: 'Under €5,000',
    message: 'We need help keeping our events page up to date, and a care plan for the site.' }),
  quote('resolved', 450, '/services/web-design', { company: 'Café Lumen', name: 'Anna Kowalska', email: 'anna@cafe-lumen.test', services: ['Web design'], budget: '€5,000–15,000', deadline: '+20',
    message: 'A refresh of our café website with an editable menu and opening hours.' }),
]

/** A `+N` date (N days after `now`) as YYYY-MM-DD; other values unchanged. */
function resolveDates(fields: Record<string, unknown>, now: number): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(fields)) out[k] = typeof v === 'string' && /^\+\d+$/.test(v) ? new Date(now + Number(v.slice(1)) * 86_400_000).toISOString().slice(0, 10) : v
  return out
}

/**
 * The submissions, through the real intake as anonymous website posts (one documentation IP each, so the rate limits do
 * not apply), then their received time and status set like a triage in Submissions would. Hosted mode only.
 */
export async function seedSubmissions(app: App, { ctx, pdf }: { ctx: Ctx; pdf: (text: string) => Uint8Array }): Promise<string[]> {
  const anon = resolveAccess({ kind: 'anonymous' }, ctx.project.id, () => undefined)
  const now = Date.now()
  const ids: string[] = []
  for (const [i, s] of DEMO_SUBMISSIONS.entries()) {
    const fields = { _formTitle: s.formTitle, _page: s.page, _site: s.site, ...resolveDates(s.fields, now), consent: true }
    const files = s.file ? [{ field: s.file.field, file: new File([pdf(s.file.text) as BlobPart], s.file.name, { type: 'application/pdf' }) }] : []
    const r = await submitForm(app, ctx.project, ctx.ds, s.type, { fields, files, access: anon, ip: `192.0.2.${10 + i}`, userAgent: 'Mozilla/5.0 (Separe seed)', origin: null, selfOrigin: app.config.publicUrl })
    ids.push(r.id)
  }
  // One write for all: the received time spread over the last five weeks and the status of each (system metadata).
  // TES-486: the submissions in progress are the owner's work queue: assigned, with follow-up dates (one overdue, one
  // today, the others later) and a few internal notes, so "Assigned to me" and "Follow-up due" have something to show.
  const store = app.store.load(ctx.ds)
  const me = personOf(ctx.access)
  const day = (d: number) => new Date(now + d * 86_400_000).toISOString().slice(0, 10)
  let queue = 0
  commitPrivate(app, ctx, DEMO_SUBMISSIONS.map((s, i) => {
    const doc = store.get(ids[i])!
    const receivedAt = new Date(now - s.hoursAgo * 3_600_000).toISOString()
    const work = me && s.status === 'in_progress' ? (() => {
      const n = queue++
      const notes = DEMO_NOTES[n] ? [{ _key: `seed-note-${n}`, text: DEMO_NOTES[n], by: me, at: new Date(now - Math.max(1, s.hoursAgo - 6) * 3_600_000).toISOString() }] : []
      return { assignee: me, assignedAt: receivedAt, assignedBy: me, followUp: day([-1, 0, 2, 5, 9][n % 5]), ...(notes.length ? { notes } : {}) }
    })() : {}
    return { ...doc, _submission: { ...(doc._submission as object), status: s.status, receivedAt, ...work } } as never
  }), 'seed')
  // TES-700: what the client details module shows in Submissions (the demo turns every module on). The intake recorded
  // the browser and the truncated address; the seed adds a country (the demo has no country database) and the time.
  DEMO_SUBMISSIONS.forEach((s, i) => {
    const c = DEMO_CLIENTS[i % DEMO_CLIENTS.length]
    seedClientDetails(app, { kind: 'submission', ref: submissionRef(ctx.ds.id, ids[i]), area: 'forms', projectId: ctx.project.id, at: new Date(now - s.hoursAgo * 3_600_000).toISOString(),
      ip: `192.0.2.${10 + i}`, ...(s.status === 'spam' ? { browser: 'Script', os: null, device: 'script', country: 'US', screen: null } : c) })
  })
  return ids
}

/** TES-700: the visitors' browsers, devices, countries and screens of the demo submissions, in turn. */
const DEMO_CLIENTS = [
  { browser: 'Chrome', os: 'macOS', device: 'desktop', country: 'SK', screen: '1440x900' },
  { browser: 'Safari', os: 'iOS', device: 'mobile', country: 'CZ', screen: '390x844' },
  { browser: 'Firefox', os: 'Windows', device: 'desktop', country: 'AT', screen: '1920x1080' },
  { browser: 'Chrome', os: 'Android', device: 'mobile', country: 'SK', screen: '412x915' },
  { browser: 'Safari', os: 'iPadOS', device: 'tablet', country: 'DE', screen: '820x1180' },
  { browser: 'Edge', os: 'Windows', device: 'desktop', country: 'GB', screen: '1536x864' },
]

/** Internal notes on the first submissions in progress (TES-486). */
const DEMO_NOTES = [
  'Called back on Tuesday. They want the proposal in PDF by Friday.',
  'Quote sent. Waiting for their purchase order.',
  'Asked for a second portfolio sample.',
]

/**
 * TES-587: one honest orphan for Media › Other files. A visitor sends a job application with a CV but without the
 * required cover letter: the intake stores the PDF, then refuses the submission (422), so the file is left over with no
 * submission (src/files/orphans.ts). Like the submissions, it is dated a few days back, so the orphans report lists it
 * (files younger than a day are never orphans). Returns the stored blob's key, or null when nothing was left.
 */
export async function seedRefusedUpload(app: App, { ctx, pdf }: { ctx: Ctx; pdf: (text: string) => Uint8Array }): Promise<string | null> {
  const anon = resolveAccess({ kind: 'anonymous' }, ctx.project.id, () => undefined)
  const bytes = pdf('Viktor Ruzicka: CV (an application that was never sent)')
  const fields = { _formTitle: 'Apply for a position', _page: '/about/careers/open-positions', _site: 'main', name: 'Viktor Ruzicka', email: 'viktor.ruzicka@example.com', position: 'Frontend developer', consent: true }
  try {
    await submitForm(app, ctx.project, ctx.ds, 'jobApplication', { fields, files: [{ field: 'cv', file: new File([bytes as BlobPart], 'viktor-ruzicka-cv.pdf', { type: 'application/pdf' }) }], access: anon, ip: '192.0.2.250', userAgent: 'Mozilla/5.0 (Separe seed)', origin: null, selfOrigin: app.config.publicUrl })
    return null // accepted after all: no orphan
  } catch { /* 422: the cover letter is required; the CV stays behind */ }
  const { createHash } = await import('node:crypto')
  const { privateBlobKey } = await import('../../forms/signed.ts')
  const key = privateBlobKey(ctx.project.id, `${createHash('sha1').update(bytes).digest('hex')}.pdf`)
  if (!app.privateBlobs.exists(key)) return null
  const { utimesSync } = await import('node:fs')
  try { const t = (Date.now() - 3 * 86_400_000) / 1000; utimesSync(app.privateBlobs.path(key), t, t) } catch { /* remote storage keeps its own time */ }
  return key
}
