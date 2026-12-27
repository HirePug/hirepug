import type { Page } from '@playwright/test'
import {
  addTeammate,
  createBoard,
  createDraft,
  expect,
  queryDatabase,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

const kept =
  'Candidate added. Your team already had details for this person, and those were kept.'
const explanation =
  "Only people who can work with candidates on all of this person's jobs can change these details. Ask an owner or admin."

/** Creates a draft and adds someone to it by hand. Ends on the application. */
async function addToOwnDraft(
  page: Page,
  title: string,
  details: Record<string, string>,
) {
  await createDraft(page, title, 'Work')
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await page.getByRole('button', { name: 'Add candidate' }).first().click()
  const dialog = page.getByRole('dialog')
  for (const [label, value] of Object.entries(details)) {
    await dialog.getByLabel(label).fill(value)
  }
  await dialog.getByRole('button', { name: 'Add candidate' }).click()
  await expect(dialog).toHaveCount(0)
}

const editButton = (page: Page) =>
  page.getByRole('main').getByRole('button', { name: 'Edit details' })
const toast = (page: Page, text: string) =>
  page.locator('[data-sonner-toast]').getByText(text, { exact: true })

test('adding a known address does not change the details that other jobs show', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Shared Shelf')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', { Applied: ['Ann One'] })
  await queryDatabase(
    'open',
    `update candidate set phone = '111' from application
     where candidate.id = candidate_id and job_id = $1`,
    [board.split('/')[3]!],
  )

  await addToOwnDraft(mia, 'Waiter', {
    'Full name': 'Someone Else',
    Email: 'ANN.ONE@example.com',
    Phone: '222',
    Location: 'Paris',
  })
  await expect(toast(mia, kept)).toBeVisible()
  await expect(mia.getByRole('heading', { name: 'Ann One' })).toBeVisible()
  await mia
    .getByRole('link', { name: 'See all applications', exact: true })
    .click()
  await expect(mia.getByText(explanation)).toBeVisible()
  await expect(editButton(mia)).toHaveCount(0)
  await mia.setViewportSize({ width: 375, height: 800 })
  await expect(mia.getByText(explanation)).toBeVisible()
  expect(
    await mia.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375)

  await page.reload()
  await page.getByRole('link', { name: 'Ann One' }).click()
  await expect(page.getByText('111', { exact: true })).toBeVisible()
  await expect(page.getByText('Paris').first()).toBeVisible()
  await expect(page.getByText('222')).toHaveCount(0)
})

test('someone who applies elsewhere can no longer be edited', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Late Change')
  const mia = await addTeammate(page, browser, 'Mia Mate')
  const board = await createBoard(page, 'Cook', {})
  await addToOwnDraft(mia, 'Waiter', {
    'Full name': 'Ann One',
    Email: 'ann@example.com',
  })
  await expect(toast(mia, 'Candidate added')).toBeVisible()
  await mia
    .getByRole('link', { name: 'Edit details and see all applications' })
    .click()
  await editButton(mia).click()
  const dialog = mia.getByRole('dialog')
  await dialog.getByLabel('Phone').fill('222')
  await queryDatabase(
    'open',
    `insert into application
       (organization_id, job_id, candidate_id, stage_id, origin)
     select job.organization_id, job.id, candidate.id, stage.id, 'applied'
     from job join candidate using (organization_id)
     join stage on stage.job_id = job.id and stage.kind = 'applied'
     where job.id = $1`,
    [board.split('/')[3]!],
  )
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(toast(mia, explanation)).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(editButton(mia)).toHaveCount(0)
  const details = mia.getByRole('main').getByText(explanation)
  await expect(details).toBeVisible()
  await expect(details.locator('..')).toBeFocused()
  await expect(mia.getByText('222')).toHaveCount(0)

  // The dialog stays closed when the right comes back.
  await shareJobs('Late Change')
  // Coming back to a tab reloads only what is more than a second old.
  await mia.clock.setFixedTime(Date.now() + 60_000)
  await mia.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(editButton(mia)).toBeVisible()
  await expect(dialog).toHaveCount(0)
})
