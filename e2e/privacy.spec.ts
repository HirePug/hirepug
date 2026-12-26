import { readFile } from 'node:fs/promises'
import {
  addCandidate,
  addTeammate,
  createDraft,
  expect,
  shareJobs,
  signUpWithCompany,
  test,
} from './fixtures.ts'

test('an owner downloads and deletes a candidate, a member cannot', async ({
  page,
  browser,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Forget Me')
  await createDraft(page, 'Gardener', 'Plants')
  const email = await addCandidate(page, 'Flora Field', true)
  const resume = (await page
    .getByRole('link', { name: 'Download cv.pdf' })
    .getAttribute('href'))!
  await page.getByRole('link', { name: /see all applications/ }).click()
  await expect(page.getByText('Personal data')).toBeVisible()
  const candidate = page.url()
  const started = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download data' }).click()
  const file = await started
  expect(file.suggestedFilename()).toMatch(/^candidate-[\d-]+\.zip$/)
  // Stored without compression, so the text can be found in it.
  const zip = (await readFile(await file.path())).toString('latin1')
  expect(zip).toContain(`"email": "${email}"`)
  expect(zip).toContain('resumes/1 cv.pdf%PDF-1.7')

  const teammate = await addTeammate(page, browser, 'Mia Member')
  await shareJobs('Forget Me')
  await teammate.goto(candidate)
  await expect(
    teammate.getByRole('heading', { name: 'Flora Field' }),
  ).toBeVisible()
  await expect(teammate.getByText('Personal data')).toHaveCount(0)
  const id = candidate.split('/').at(-1)!
  expect(
    (await teammate.request.get(`/api/export/candidates/${id}`)).status(),
  ).toBe(403)
  for (const path of ['/settings/privacy', '/settings/audit']) {
    await teammate.goto(path)
    await expect(teammate.getByText('You can’t open this page')).toBeVisible()
  }

  await page.goto(candidate)
  await page
    .getByRole('button', { name: 'Delete candidate Flora Field' })
    .click()
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete candidate' })
    .click()
  await expect(page.getByText('Flora Field was deleted')).toBeVisible()
  await expect(page.getByText('No candidates yet')).toBeVisible()
  expect((await page.request.get(resume)).status()).toBe(404)

  await page.goto('/settings/audit')
  const rows = page.getByRole('row')
  await expect(rows.nth(1)).toContainText('Olga OwnerDeleted 1 candidate')
  await expect(rows.nth(2)).toContainText(
    'Olga OwnerDownloaded the data of a candidate',
  )
  await expect(page.getByText('Flora')).toHaveCount(0)
})

test('a time limit warns before it deletes anyone', async ({ page }) => {
  await signUpWithCompany(page, 'Olga Owner', 'Short Memory')
  await createDraft(page, 'Archivist', 'Files')
  await addCandidate(page, 'Rita Record')
  await page.getByRole('button', { name: 'Reject…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reject' }).click()
  await expect(page.getByText('Olga Owner rejected Rita')).toBeVisible()

  await page.goto('/settings/privacy')
  const automatic = page.getByLabel('Delete them automatically')
  const other = page.getByRole('button', { name: 'Other' })
  const days = page.getByRole('textbox', { name: 'Delete after' })
  const save = page.getByRole('button', { name: 'Save changes' })
  await automatic.check()
  await other.click()
  await days.fill('0')
  await expect(
    page.getByText('Enter a number of days from 1 to 3,650.'),
  ).toBeVisible()
  await expect(save).toBeDisabled()
  await days.fill('1')
  await expect(
    page.getByText(/1 candidate would be deleted tonight/),
  ).toBeVisible()
  await save.click()
  const warning = page.getByRole('alertdialog')
  await expect(warning).toContainText('Delete 1 candidate tonight?')
  await warning.getByRole('button', { name: 'Go back' }).click()
  await page.reload()
  await expect(page.getByLabel('Keep them until I delete them')).toBeChecked()

  await automatic.check()
  await page.getByRole('button', { name: '90 days' }).click()
  await expect(page.getByText(/Nobody would be deleted tonight/)).toBeVisible()
  await save.click()
  await expect(page.getByText('Saved. Automatic deletion is on.')).toBeVisible()
  await other.click()
  await days.fill('1')
  await save.click()
  await warning.getByRole('button', { name: 'Save and delete tonight' }).click()
  await expect(page.getByText('Saved. Automatic deletion is on.')).toBeVisible()
  await page.reload()
  await expect(days).toHaveValue('1')
})

test('an owner deletes the organization after typing its name, an admin cannot', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Olga Owner', 'Closing Time')
  const admin = await addTeammate(page, browser, 'Andy Admin')
  await page.goto('/settings/team')
  await page.getByLabel('Role of Andy Admin').click()
  await page.getByRole('option', { name: 'Admin' }).click()
  await expect(page.getByText('Andy Admin is now Admin')).toBeVisible()
  await page.goto('/settings/organization')
  await page.getByRole('button', { name: 'Delete organization' }).click()
  const name = page.getByLabel('Type "Closing Time" to confirm')
  const button = page.getByRole('button', { name: 'Delete for good' })
  await name.fill('Closing')
  await expect(button).toBeDisabled()
  await name.fill('closing time')

  // The owner's request, stopped on its way and sent by the admin instead.
  await page.route('**/_serverFn/**', (route) => route.abort(), { times: 1 })
  const stopped = page.waitForRequest(
    (request) =>
      request.url().includes('/_serverFn/') && request.method() === 'POST',
  )
  await button.click()
  const original = await stopped
  const { cookie: _, ...headers } = original.headers()
  const attempt = await admin.request.post(original.url(), {
    data: original.postDataBuffer() ?? undefined,
    headers: { ...headers, 'sec-fetch-site': 'same-origin' },
  })
  expect(attempt.status()).toBe(403)
  expect(await attempt.text()).toContain('Only owners can do this.')
  await admin.goto('/settings/organization')
  await expect(
    admin.getByRole('heading', { name: 'Company details' }),
  ).toBeVisible()
  await expect(
    admin.getByRole('heading', { name: 'Delete organization' }),
  ).toHaveCount(0)
  await expect(admin.getByRole('link', { name: 'Audit log' })).toHaveCount(0)
  await admin.goto('/settings/audit')
  await expect(admin.getByText('You can’t open this page')).toBeVisible()

  await button.click()
  await expect(page).toHaveURL(/\/create-organization$/)
  expect((await page.request.get('/jobs/closing-time')).status()).toBe(404)
})
