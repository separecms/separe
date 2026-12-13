// TES-551 (M4): proposed instructions and expiry on the seeded demo, desktop and 375 px (the mobile project).
//  1. The Demo agent's token proposes two project notes over the API. Settings › AI › Instructions › Proposed lists
//     them (?status=pending opens that filter); one opens with who proposed it and why, is changed and accepted (it
//     moves to the project's group, active, with the change); the other is rejected and gone. A token cannot accept.
//  2. Expiry: an instruction with a past expiry date shows as Expired; clearing the date in the editor brings it back.
// Everything a test makes is deleted in a finally block.
import { request, type APIRequestContext, type Page } from '@playwright/test'
import { test, expect, uid, studio, PID, seeded } from '../support/fixtures.ts'

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
const ok = async (r: Promise<import('@playwright/test').APIResponse>) => { const x = await r; expect(x.ok(), await x.text()).toBe(true); return x.json() }

async function agentApi(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: seeded.url, extraHTTPHeaders: { authorization: `Bearer ${seeded.tokens!.agent}` } })
}

test('proposals: listed under Proposed, accepted with a change by a person, rejected; a token cannot accept', async ({ page, api }) => {
  test.setTimeout(120_000)
  const tag = uid()
  const agent = await agentApi()
  const ids: string[] = []
  try {
    const a = await ok(agent.post(`/v1/projects/${PID}/ai/instructions/propose`, { data: { slug: `bold-${tag}`, title: `Bold names ${tag}`, body: 'Product names are in bold.', reason: 'The editor fixed it twice' } }))
    const b = await ok(agent.post(`/v1/projects/${PID}/ai/instructions/propose`, { data: { slug: `tone-${tag}`, title: `Casual ${tag}`, body: 'Write casually.' } }))
    ids.push(a.instruction.id, b.instruction.id)
    expect(a.instruction.status).toBe('pending')
    // An agent cannot accept its own proposal, even with the right token.
    const refused = await agent.post(`/v1/projects/${PID}/ai/instructions/${a.instruction.id}/accept`, { data: {} })
    expect(refused.status()).toBe(403)

    await page.goto(studio('/settings/ai/instructions?status=pending'))
    const view = page.getByTestId('instructions-view')
    await expect(view.getByTestId('instructions-filter-proposed')).toHaveAttribute('data-state', 'on')
    const group = view.locator('[data-testid="instructions-group"][data-group="proposed"]')
    const rowA = group.locator(`[data-testid="instruction-row"][data-slug="bold-${tag}"]`)
    await expect(rowA).toHaveAttribute('data-state', 'pending')
    await expect(rowA).toContainText('The editor fixed it twice')
    await noOverflow(page)

    // Open it: who proposed it and why; change it; accept with the change.
    await rowA.click()
    const sheet = page.getByTestId('instruction-sheet')
    await expect(sheet.getByTestId('instruction-proposal')).toContainText('Proposed by')
    await expect(sheet.getByTestId('instruction-save')).toHaveCount(0)
    await sheet.getByTestId('instruction-body').fill('Product names are always in bold.')
    await expect(sheet.getByTestId('instruction-effect')).toHaveAttribute('data-state', /ok|warning/)
    await noOverflow(page)
    await sheet.getByTestId('instruction-accept').click()
    await expect(sheet).toBeHidden()
    await view.getByTestId('instructions-filter-all').click()
    const accepted = view.locator('[data-testid="instructions-group"][data-group="project"]').locator(`[data-testid="instruction-row"][data-slug="bold-${tag}"]`)
    await expect(accepted).toHaveAttribute('data-state', 'active')
    const got = await ok(api.get(`/v1/projects/${PID}/ai/instructions/${a.instruction.id}`))
    expect(got.instruction.body).toBe('Product names are always in bold.')
    expect(got.instruction.status).toBe('active')

    // The other: rejected, gone.
    await view.getByTestId('instructions-filter-proposed').click()
    await group.locator(`[data-testid="instruction-row"][data-slug="tone-${tag}"]`).click()
    await sheet.getByTestId('instruction-reject').click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reject' }).click()
    await expect(sheet).toBeHidden()
    expect((await api.get(`/v1/projects/${PID}/ai/instructions/${b.instruction.id}`)).status()).toBe(404)
  } finally {
    for (const id of ids) await api.delete(`/v1/projects/${PID}/ai/instructions/${id}`)
    await agent.dispose()
  }
})

test('expiry: a past date shows Expired; clearing it in the editor brings the instruction back', async ({ page, api }) => {
  test.setTimeout(90_000)
  const tag = uid()
  const r = await ok(api.post(`/v1/projects/${PID}/ai/instructions`, { data: { slug: `sale-${tag}`, title: `Sale ${tag}`, body: 'Mention the holiday sale.', expiresAt: '2001-01-01' } }))
  try {
    await page.goto(studio('/settings/ai/instructions'))
    const view = page.getByTestId('instructions-view')
    const row = view.locator(`[data-testid="instruction-row"][data-slug="sale-${tag}"]`)
    await expect(row).toHaveAttribute('data-state', 'expired')
    await expect(row.getByTestId('instruction-last-used')).toContainText('Not used yet')
    await row.click()
    const sheet = page.getByTestId('instruction-sheet')
    await expect(sheet.getByTestId('instruction-expires-input')).toHaveValue('Jan 1, 2001') // TES-821: in the Studio's date format
    await sheet.getByTestId('instruction-expires-clear').click()
    await expect(sheet.getByTestId('instruction-effect')).toHaveAttribute('data-state', /ok|warning/)
    await noOverflow(page)
    await sheet.getByTestId('instruction-save').click()
    await expect(sheet).toBeHidden()
    await expect(row).toHaveAttribute('data-state', 'active')
    // The Unused filter lists it (never used yet).
    await view.getByTestId('instructions-filter-unused').click()
    await expect(view.locator('[data-testid="instructions-group"][data-group="unused"]').locator(`[data-testid="instruction-row"][data-slug="sale-${tag}"]`)).toBeVisible()
  } finally {
    await api.delete(`/v1/projects/${PID}/ai/instructions/${r.instruction.id}`)
  }
})
