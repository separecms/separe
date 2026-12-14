// The site's forms, defined here and deployed with the schema (`npm run schema:deploy`, see separe.schema.ts).
// Each website form is its own private type with its own fields and rules; submissions are never readable without a
// token. The browser renders and checks a form from these definitions (components/forms/Form.tsx: validateForm() has
// the same rules and codes as the server); the server action submits with client.forms.submit('<name>', formData).
// How a form is run (statuses, notifications, retention, rate limits, allowed origins) is a project setting in the
// Studio (Submissions › Form settings), not code.
import { defineForm } from 'separe/forms'

const CONSENT = 'I agree that my details are stored to answer my request (see the privacy policy).'
const INTERNAL_NOTE = { name: 'internalNote', type: 'text', title: 'Internal note', readOnly: true, description: 'For the team; never accepted from the form.' }

export const contact = defineForm({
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

export const consultation = defineForm({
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

export const metrologyOrder = defineForm({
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

// More forms with private submissions (the demo seeds them; the newsletter signup is on every page, components/NewsletterForm.tsx).
export const NEWSLETTER_TOPICS = ['Product news', 'Guides and tutorials', 'Events', 'Case studies']
const QUOTE_SERVICES = ['Web design', 'Development', 'E-shop', 'SEO', 'Content', 'Hosting and care']
const QUOTE_BUDGETS = ['Under €5,000', '€5,000–15,000', '€15,000–50,000', 'Over €50,000']

export const newsletter = defineForm({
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

export const jobApplication = defineForm({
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

export const eventRegistration = defineForm({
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

export const quoteRequest = defineForm({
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

// ---------------------------------------------------------------- where the forms are on the website
// The seed's submissions name the page each form is on (src/cli/seed/forms.ts in the Separe repository); the Submissions screen shows
// that page and the heading above the form (`_page`, `_formTitle`). Keep this list in sync with the seed.

/** Every website form by name, for the form renderer (components/forms/) and its server action. */
export const FORMS = { contact, consultation, metrologyOrder, newsletter, jobApplication, eventRegistration, quoteRequest }
export type FormName = keyof typeof FORMS

/** The form below a CMS page, by page id: Services › Web design, About › Careers › Open positions, … */
export const PAGE_FORMS: Record<string, FormName> = {
  services: 'quoteRequest',
  'web-design': 'quoteRequest',
  'content-strategy': 'quoteRequest',
  consultation: 'consultation',
  metrology: 'metrologyOrder',
  'open-positions': 'jobApplication',
}
