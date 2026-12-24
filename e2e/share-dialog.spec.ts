import {
  closeJob,
  createDraft,
  expect,
  newVisitor,
  publishDraft,
  shareDialog,
  signUpWithCompany,
  test,
} from './fixtures.ts'

test('publishing a job for the first time opens the share dialog', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Proud Sharers')
  const title = 'R&D "Chef" #1 🍳'
  await createDraft(page, title, 'Cook')
  await page.getByRole('link', { name: 'Stages' }).click()
  await expect(page.getByRole('button', { name: 'Add stage' })).toBeVisible()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const outside: string[] = []
  page.on('request', (request) => {
    if (!request.url().startsWith(baseURL!)) outside.push(request.url())
  })

  await page.getByRole('button', { name: 'Publish' }).click()
  const share = shareDialog(page)
  await expect(share).toBeVisible()
  await expect(page.getByText('Job published')).toBeVisible()
  const address = `${baseURL}/jobs/proud-sharers/r-d-chef-1`
  await expect(share.getByText(address, { exact: true })).toBeVisible()
  const visitor = await newVisitor(browser)
  expect((await visitor.goto(address))?.status()).toBe(200)

  await share.getByRole('button', { name: 'Copy link' }).click()
  await expect(page.getByText('Copied the link')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    address,
  )

  // Nothing reaches the other sites before someone follows a link.
  await page.waitForLoadState('networkidle')
  expect(outside).toEqual([])
  await page
    .context()
    .route(/^https:\/\/(x|www\.linkedin)\.com\//, (route) =>
      route.fulfill({ body: 'Share' }),
    )
  for (const [name, host, params] of [
    ['Share on X', 'x.com', { text: `We're hiring: ${title}`, url: address }],
    ['Share on LinkedIn', 'www.linkedin.com', { url: address }],
  ] as const) {
    const popup = page.waitForEvent('popup')
    await share.getByRole('link', { name }).click()
    const tab = await popup
    await tab.waitForURL(/^https:/)
    const url = new URL(tab.url())
    expect(url.host).toBe(host)
    expect(Object.fromEntries(url.searchParams)).toEqual(params)
    await tab.close()
    await expect(share).toBeVisible()
  }

  // The focus goes round inside the dialog, then back to the header.
  for (let n = 0; n < 7; n++) {
    await page.keyboard.press('Tab')
    await expect(share.locator(':focus')).toHaveCount(1)
  }
  await page.keyboard.press('Escape')
  await expect(share).toHaveCount(0)
  const view = page.getByRole('link', { name: 'View job post' })
  await expect(view).toBeFocused()
  await expect(view).toHaveAttribute('href', address)
  await expect(
    page.locator('[data-slot=badge]', { hasText: 'Open' }),
  ).toBeVisible()
  await expect(page).toHaveURL(/\/stages$/)

  await page.getByRole('link', { name: 'Details' }).click()
  await expect(page.getByLabel('Job title')).toHaveValue(title)
  await expect(share).toHaveCount(0)
  await page.reload()
  await page.getByRole('button', { name: 'More' }).click()
  await expect(page.getByRole('menuitem', { name: 'Close job' })).toBeVisible()
  await expect(share).toHaveCount(0)
})

test('only a first publishing opens the share dialog', async ({ page }) => {
  await signUpWithCompany(page, 'Owner', 'First Timers')
  const share = shareDialog(page)
  const more = async (item: string) => {
    await page.getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: item }).click()
  }
  const archive = async () => {
    await more('Archive job')
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Archive job' })
      .click()
    await expect(
      page.locator('[data-slot=badge]', { hasText: 'Archived' }),
    ).toBeVisible()
  }
  const reopen = async (status: string) => {
    await more('Reopen job')
    await expect(
      page.locator('[data-slot=badge]', { hasText: status }),
    ).toBeVisible()
    // Time for a dialog that should not be there.
    await page.waitForTimeout(500)
    await expect(share).toHaveCount(0)
  }

  // Refused without a description.
  await createDraft(page, 'Sailor', '')
  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByText('Write a description before')).toBeVisible()
  await expect(share).toHaveCount(0)

  await createDraft(page, 'Pilot', 'Fly')
  await archive()
  await reopen('Draft')
  await publishDraft(page)
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  await reopen('Open')
  await archive()
  await reopen('Open')

  await more('Duplicate job')
  await expect(
    page.getByRole('heading', { name: 'Pilot (copy)' }),
  ).toBeVisible()
  await publishDraft(page)
})

test('everything in the share dialog is in reach on a small screen', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Tiny Windows')
  await createDraft(page, 'W'.repeat(120), 'Long')
  await page.setViewportSize({ width: 320, height: 400 })
  await page.getByRole('button', { name: 'Publish' }).click()
  const share = shareDialog(page)
  await expect(share).toBeVisible()
  expect(
    await share.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true)
  for (const control of [
    share.getByRole('button', { name: 'Copy code' }),
    share.getByRole('link', { name: 'Share on LinkedIn' }),
    share.getByRole('button', { name: 'Close' }),
  ]) {
    await control.scrollIntoViewIfNeeded()
    await expect(control).toBeInViewport({ ratio: 1 })
  }
  // A click outside closes it.
  await page.mouse.click(4, 4)
  await expect(share).toHaveCount(0)
})
