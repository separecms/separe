// TES-858: public and private fields in one type. A client project (`project`) is a case study on the website (title,
// client, summary, services, year) and the team's own record of the work in the private "Internal" tab: the budget, the
// client contact and internal notes. The website, viewers and read tokens never get the private values; editors,
// contributors, admins and agents with their role do (permission content:private-fields). TES-859: the internal notes
// show on both tabs (one value); a private tab makes them private.
// Mirrored by examples/next-site/separe.schema.ts (the website lists the case studies at /work, public fields only).
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { TypeDef } from '../../schema/types.ts'

export const PROJECT_TYPE: TypeDef = {
  name: 'project', type: 'document', title: 'Client project', icon: 'briefcase',
  description: 'Work for a client: the case study on the website, and the team\'s internal record (budget, client contact, notes), which only people and agents allowed to read private fields see.',
  groups: [
    { name: 'caseStudy', title: 'Case study', default: true },
    { name: 'internal', title: 'Internal', visibility: 'private' },
  ],
  fieldsets: [{ name: 'contact', title: 'Client contact' }],
  fields: [
    { name: 'title', type: 'string', group: 'caseStudy', validation: { required: true } },
    { name: 'slug', type: 'slug', group: 'caseStudy', options: { source: 'title' }, validation: { required: true } },
    { name: 'client', type: 'string', title: 'Client', group: 'caseStudy', description: 'The client\'s name as the case study shows it.' },
    { name: 'year', type: 'number', group: 'caseStudy', validation: { integer: true, min: 2000, max: 2100 } },
    { name: 'services', type: 'array', group: 'caseStudy', of: [{ type: 'string' }], options: { layout: 'tags' } },
    { name: 'summary', type: 'text', group: 'caseStudy', options: { rows: 3 }, validation: { max: 300 } },
    { name: 'budget', type: 'number', title: 'Budget (EUR)', group: 'internal', description: 'Agreed budget without VAT.' },
    { name: 'health', type: 'string', title: 'Health', group: 'internal', options: { list: [{ value: 'onTrack', title: 'On track' }, { value: 'atRisk', title: 'At risk' }, { value: 'offTrack', title: 'Off track' }], layout: 'radio' } },
    { name: 'contactName', type: 'string', title: 'Name', group: 'internal', fieldset: 'contact' },
    { name: 'contactEmail', type: 'email', title: 'Email', group: 'internal', fieldset: 'contact' },
    // TES-859: on both tabs, one value; private because the Internal tab is private.
    { name: 'internalNotes', type: 'text', title: 'Internal notes', group: ['caseStudy', 'internal'], options: { rows: 4 }, description: 'For the team: what to watch, what was promised. Never on the website.' },
  ],
} as TypeDef

/** The demo's two client projects, published: their case studies are public, their internal tab is not. */
export const DEMO_PROJECTS = ['project-harbour-lab', 'project-rail-gauges']

export function seedProjects(app: App, ctx: Ctx) {
  app.content.actions(ctx, [
    { actionType: 'create', type: 'project', id: DEMO_PROJECTS[0], attributes: {
      title: 'Calibration lab for Harbour Works', slug: { _type: 'slug', current: 'harbour-works-lab' }, client: 'Harbour Works', year: 2025,
      services: ['Lab design', 'Calibration', 'Training'], summary: 'A calibration lab inside the client\'s workshop: torque, pressure and length, with certificates the auditors accept.',
      budget: 184000, health: 'onTrack', contactName: 'Ines Marek', contactEmail: 'ines.marek@example.com',
      internalNotes: 'Second phase (thermal chamber) is likely in Q3. They pay on 60 days; keep the deposit at 30%.' } },
    { actionType: 'publish', id: DEMO_PROJECTS[0] },
    { actionType: 'create', type: 'project', id: DEMO_PROJECTS[1], attributes: {
      title: 'Track gauges for a regional railway', slug: { _type: 'slug', current: 'regional-railway-gauges' }, client: 'Regional Rail', year: 2024,
      services: ['Metrology', 'Field service'], summary: 'Calibration of track gauges in the field, with a mobile lab that visits the depots.',
      budget: 62500, health: 'atRisk', contactName: 'Tomas Halas', contactEmail: 'tomas.halas@example.com',
      internalNotes: 'Depot access slips every month. Ask for a fixed weekday before quoting the renewal.' } },
    { actionType: 'publish', id: DEMO_PROJECTS[1] },
  ])
}
