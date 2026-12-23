import { expect, signUpWithCompany, test } from './fixtures.ts'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

test('an owner edits the organization and its logo', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'Old Name')
  await page.getByRole('link', { name: 'Settings' }).click()

  const save = page.getByRole('button', { name: 'Save changes' })
  await page.getByLabel('Company name').fill('New Name')
  await page.getByLabel('Website').fill('example')
  await expect(
    page.getByText('Enter a web address, such as example.com.'),
  ).toBeVisible()
  await expect(save).toBeDisabled()

  await page.getByLabel('Website').fill('example.com')
  await save.click()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('complementary').getByText('New Name'),
  ).toBeVisible()

  await page.getByLabel('Logo file').setInputFiles({
    name: 'logo.png',
    mimeType: 'image/png',
    buffer: Buffer.from('<svg onload="alert(1)">'),
  })
  await expect(page.getByText('Use a PNG or JPEG image.')).toBeVisible()

  await page
    .getByLabel('Logo file')
    .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png })
  const logo = page.getByRole('img', { name: 'Your logo' })
  await expect(logo).toBeVisible()
  const response = await page.request.get((await logo.getAttribute('src'))!)
  expect(response.headers()['content-type']).toBe('image/png')
  expect(await response.body()).toEqual(png)

  await page.reload()
  await expect(page.getByLabel('Website')).toHaveValue('https://example.com')
  await page.getByRole('button', { name: 'Remove' }).click()
  await expect(logo).toHaveCount(0)
})

test('a company address must be free and not reserved', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Taken Address')
  await page.goto('/settings/organization')
  const address = page.getByLabel('Careers page address')
  await address.fill('settings')
  await expect(page.getByText('This address is reserved.')).toBeVisible()
  await page.getByRole('button', { name: 'Save changes' }).click()
  // Under the field and in the save bar, once the server has answered.
  await expect(page.getByText('This address is reserved.').last()).toBeVisible()
  await expect(page.getByText('Saved', { exact: true })).toHaveCount(0)

  const other = await browser.newContext({ baseURL })
  const otherPage = await other.newPage()
  await signUpWithCompany(otherPage, 'Owner', 'Another Address')
  await otherPage.goto('/settings/organization')
  await otherPage.getByLabel('Careers page address').fill('taken-address')
  await expect(
    otherPage.getByText('This address is already taken.'),
  ).toBeVisible()
})
