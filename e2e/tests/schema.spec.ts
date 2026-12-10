// 0.17: the Schema screen is a read-only explorer for a schema managed in code (the demo, like examples/next-site);
// an admin of a project without a repository takes it over ("Edit in the Studio") and edits the JSON, saved through
// the dry-run review. TES-149: a breaking change that no document fails saves without force, with a warning.
import { test, expect, uid, PID, studio } from '../support/fixtures.ts'

test('schema explorer: managed in code, fields with rules, the code; nothing to edit', async ({ page }) => {
  await page.goto(studio('/schema/post'))
  await expect(page.getByRole('heading', { name: 'Schema', level: 1 })).toBeVisible()
  await expect(page.getByText('Managed in code')).toHaveCount(1) // TES-517: said once, by the banner
  await expect(page.getByText('separe schema deploy').first()).toBeVisible()
  const type = page.getByRole('region', { name: 'Post' })
  await expect(type.getByText('title', { exact: true })).toBeVisible()
  await expect(type.getByText('Required', { exact: true }).first()).toBeVisible() // TES-758: the builder's wording and case
  await type.getByTestId('type-menu').click() // TES-517: one primary action per type; the rest is in its menu
  await page.getByRole('menuitem', { name: 'Show code' }).click()
  await expect(type.getByTestId('type-code')).toContainText(/defineField\(\{\s+name: 'title'/)
  await expect(page.getByRole('tab', { name: 'Edit JSON' })).toHaveCount(0)
  await page.getByRole('tab', { name: 'Code' }).click()
  await expect(page.getByRole('main')).toContainText('export default defineSchema([')
})

test('take over a project without a repository, then save a breaking change from the JSON editor', async ({ page, api }) => {
  // Its own project: the owner is per project, and the demo stays managed in code for the other specs.
  const created = await api.post('/v1/projects', { data: { name: uid('Live ') } })
  expect(created.status(), await created.text()).toBe(201)
  const pid = (await created.json()).project.id as string
  const deploy = await api.post(`/v1/projects/${pid}/schema/deploy`, { data: { schema: { types: [{ name: 'gadget', type: 'document', title: 'Gadget', fields: [{ name: 'label', type: 'string' }] }] } } })
  expect(deploy.status(), await deploy.text()).toBe(200)

  await page.goto(`/admin/p/${pid}/production/schema/gadget`)
  await expect(page.getByText('Managed in code').first()).toBeVisible()
  await page.getByRole('button', { name: 'Edit in the Studio' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('Edit the schema in the Studio?')
  await confirm.getByRole('button', { name: 'Edit in the Studio' }).click()
  await expect(page.getByText('Edited live').first()).toBeVisible()
  await expect.poll(async () => (await (await api.get(`/v1/projects/${pid}/schema/owner`)).json()).owner).toBe('live')

  await page.getByRole('tab', { name: 'Edit JSON' }).click()
  const json = page.getByRole('textbox', { name: 'Schema JSON' })
  await expect(page.getByText('Valid JSON · edits sync with the visual editor')).toBeVisible() // TES-474: the editor is ready
  const schema = JSON.parse(await json.inputValue())
  schema.types[0].fields[0].validation = { required: true }
  await json.fill(JSON.stringify(schema, null, 2))
  await page.getByRole('button', { name: 'Review & save' }).click()
  const review = page.getByRole('dialog', { name: 'Review schema changes' })
  await expect(review).toContainText('1 breaking')
  await expect(review.getByRole('button', { name: 'Save anyway (force)' })).toHaveCount(0)
  await review.getByRole('button', { name: 'Save schema' }).click()
  await expect(review).toBeHidden()
  await expect.poll(async () => (await (await api.get(`/v1/projects/${pid}/schema/types/gadget`)).json()).type.fields[0].validation?.required).toBe(true)
  await api.delete(`/v1/projects/${pid}?confirm=${pid}`)
  void PID
})
