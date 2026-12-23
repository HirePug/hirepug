import {
  addTeammate,
  expect,
  invite,
  publishJob,
  signUpWithCompany,
  test,
} from './fixtures.ts'

test('a new company is guided through its first steps', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'First Steps')
  const list = page.getByRole('region', { name: 'Get started' })
  await expect(list.getByText('0 of 4 done')).toBeVisible()
  await expect(list.getByRole('link', { name: 'Add logo' })).toBeVisible()

  await publishJob(page, 'First Hire')
  await invite(page, 'teammate@example.com')
  await page.goto('/dashboard')
  await expect(list.getByText('2 of 4 done')).toBeVisible()
  await expect(list.getByText('Create your first job (done)')).toBeVisible()
  await expect(list.getByText('Invite a teammate (done)')).toBeVisible()
  await expect(list.getByRole('button', { name: 'Copy link' })).toBeVisible()

  await list.getByRole('button', { name: 'Hide this list' }).click()
  await expect(list).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
  await expect(list).toHaveCount(0)
})

test('members do not see the list', async ({ page, browser }) => {
  await signUpWithCompany(page, 'Owner', 'Members Too')
  const member = await addTeammate(page, browser, 'Member')
  await expect(member.getByText('No interviews coming up')).toBeVisible()
  await expect(member.getByRole('region', { name: 'Get started' })).toHaveCount(
    0,
  )
})
