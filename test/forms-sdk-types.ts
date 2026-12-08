// 0.15 (WS-G): compile-time checks of defineForm, validateForm and the typed client.forms.submit (run by `npm run typecheck`).
import { createClient } from 'separe'
import { defineForm, validateForm, type InferFormValues } from 'separe/forms'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
const expect = <T extends true>(_?: T) => {}

const contact = defineForm({
  name: 'contact',
  fields: [
    { name: 'email', type: 'email', required: true },
    { name: 'topic', type: 'select', options: ['sales', 'support'], required: true },
    { name: 'guests', type: 'number' },
    { name: 'cv', type: 'file' },
    { name: 'consent', type: 'boolean', consent: true },
    { name: 'note', type: 'text', readOnly: true },
  ],
  requireToken: false,
})

expect<Equal<typeof contact.name, 'contact'>>()
expect<Equal<typeof contact.visibility, 'private'>>()

void (0 as unknown as InferFormValues<{ fields: [{ name: 'a'; type: 'string'; required: true }] }>)
type Values = NonNullable<typeof contact['__values']>
expect<Equal<Values['email'], string>>()
expect<Equal<Values['topic'], 'sales' | 'support'>>()
expect<Equal<Values['guests'], number | undefined>>()
expect<Equal<Values['cv'], Blob | undefined>>()
expect<Equal<Values['consent'], boolean>>()
// @ts-expect-error readOnly fields are not inputs
void (({} as Values).note)

// SepareForms is augmented by the generated golden file test/fixtures/typegen/queries.generated.ts (the demo's forms).

export async function checks() {
  const r = validateForm(contact, { email: 'a@b.c' })
  const topicError: string | undefined = r.fieldErrors.topic
  const first: { path: string; code: string; message: string; field: string | null } | undefined = r.errors[0]
  void topicError; void first
  const client = createClient({ apiHost: 'http://cms.test', projectId: 'p', dataset: 'production' })
  await client.forms.submit('contact', { name: 'Ada', email: 'a@b.c', message: 'Hi', consent: true, _site: 'main' })
  await client.forms.submit('contact', new FormData())
  // @ts-expect-error missing the required message
  await client.forms.submit('contact', { name: 'Ada', email: 'a@b.c', consent: true })
  // @ts-expect-error quantity is a number
  await client.forms.submit('metrologyOrder', { company: 'X', name: 'Y', email: 'a@b.c', phone: '1', instrument: 'Caliper', quantity: '2', consent: true })
  await client.forms.submit('someOtherForm', { anything: 1 }) // untyped forms still work
  const res = await client.forms.submit('someOtherForm', { email: 'a@b.c' })
  void res.id
  // @ts-expect-error 0.17: submitForm is removed (client.forms.submit is the one way to submit)
  void client.submitForm
}
