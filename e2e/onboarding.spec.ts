import {
  addTeammate,
  expect,
  expectSlugToFit,
  fillSignUp,
  invite,
  publishJob,
  signUpWithCompany,
  test,
  uniqueEmail,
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

test('the card for a new company has the same space on both sides', async ({
  page,
}) => {
  await page.goto('/sign-up')
  await fillSignUp(page, 'Owner', uniqueEmail('owner'))
  const next = page.getByRole('button', { name: 'Continue' })
  await expect(next).toBeEnabled()
  const address = page.getByRole('textbox', { name: 'Careers page address' })
  const fields = [
    page.getByLabel('Company name'),
    // With the fixed part of the address in front of it.
    address.locator('..'),
    next,
  ]
  const expectEven = async () => {
    for (const width of [375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      const card = (await page
        .getByRole('heading', { name: 'Set up your company' })
        .locator('../..')
        .boundingBox())!
      for (const field of fields) {
        const box = (await field.boundingBox())!
        const left = box.x - card.x
        const right = card.x + card.width - box.x - box.width
        expect(left).toBeGreaterThan(20)
        expect(Math.abs(left - right), `${width}`).toBeLessThanOrEqual(1)
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width)
    }
  }
  await expectEven()
  await address.locator('..').evaluate((box) => {
    box.querySelector('span')!.textContent =
      `careers.${'a-very-long-company-name.'.repeat(3)}example.com/jobs/`
  })
  await expectEven()
  await expectSlugToFit(page)
})
