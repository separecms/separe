// A website form with its texts in the page language: the server part of components/forms/Form.tsx.
import { FIELD_LABELS_DE, getCopy } from '@/lib/copy'
import type { FormName } from '@/lib/forms'
import { Form } from './Form'

export async function FormBlock({ form, title, page, site, lang, refs }: { form: FormName; title: string; page?: string; site: string; lang: string; refs?: Record<string, string | string[]> }) {
  const c = await getCopy(lang)
  const copy = {
    send: c('form.send'), sending: c('form.sending'), sent: form === 'contact' ? c('contact.sent') : c('form.sent'), check: c('form.check'),
    tooMany: c('form.tooMany'), failed: c('form.failed'), optional: c('form.optional'), choose: c('form.choose'), consent: c('form.consent'),
  }
  return <Form form={form} title={title} page={page} site={site} copy={copy} labels={lang === 'de' ? FIELD_LABELS_DE : undefined} refs={refs} />
}
