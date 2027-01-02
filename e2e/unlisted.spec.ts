import type { Page } from '@playwright/test'
import {
  agreeBox,
  chooseDepartment,
  chooseLocation,
  closeJob,
  createDraft,
  emailedLink,
  expect,
  newVisitor,
  publishDraft,
  publishJob,
  shareDialog,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const visibility = (page: Page, name: 'Public' | 'Unlisted') =>
  page
    .getByRole('group', { name: 'Visibility' })
    .getByRole('radio', { name: new RegExp(`^${name}`) })

const badge = (page: Page) =>
  page.locator('[data-slot=badge]', { hasText: 'Unlisted' })

test('an unlisted job works by its link and is in no public list', async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  test.setTimeout(90_000)
  const owner = await signUpWithCompany(page, 'Owner', 'Quiet Hire')
  const listed = await publishJob(page, 'Public Cook')

  await createDraft(page, 'Hidden Chef', 'Cook in secret')
  await expect(visibility(page, 'Public')).toBeChecked()
  await chooseDepartment(page, 'Secret Kitchen')
  await chooseLocation(page, 'Hidden Valley')

  // By keyboard, and Discard takes it back.
  const save = page.getByRole('button', { name: 'Save changes' })
  await visibility(page, 'Public').focus()
  await page.keyboard.press('ArrowDown')
  await expect(visibility(page, 'Unlisted')).toBeChecked()
  await expect(page.getByText('You have unsaved changes.')).toBeVisible()
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(visibility(page, 'Public')).toBeChecked()
  await expect(save).toBeDisabled()

  await chooseDepartment(page, 'Secret Kitchen')
  await chooseLocation(page, 'Hidden Valley')
  await visibility(page, 'Unlisted').check()
  await save.click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  await page.reload()
  await expect(visibility(page, 'Unlisted')).toBeChecked()
  const address = `${baseURL}/jobs/quiet-hire/hidden-chef`
  await page.getByRole('button', { name: 'Publish' }).click()
  // The dialog has the link, and nothing that advertises the job.
  const share = shareDialog(page)
  await expect(share.getByText(address, { exact: true })).toBeVisible()
  await expect(share).toContainText('Only people with the link can find')
  await expect(share.getByRole('button')).toHaveText(['Copy link', 'Close'])
  await expect(share.getByRole('link')).toHaveCount(0)
  await expect(share).not.toContainText('<script')
  await share.getByRole('button', { name: 'Close' }).click()
  await expect(share).toHaveCount(0)
  const details = page.url()
  await expect(
    page.getByRole('link', { name: 'View job post' }),
  ).toHaveAttribute('href', address)

  const html = async (url: string) => {
    const response = await request.get(url)
    expect(response.status(), url).toBe(200)
    return response.text()
  }
  const lists = [
    '/jobs/quiet-hire',
    '/embed/quiet-hire',
    '/api/public/quiet-hire/jobs.json',
    '/jobs/quiet-hire/sitemap.xml',
  ]
  const expectListed = async (shown: boolean) => {
    for (const path of lists) {
      const body = await html(path)
      expect(body, path).toContain('public-cook')
      expect(body.includes('hidden-chef'), path).toBe(shown)
      // Its department and location would be filters.
      expect(/Secret Kitchen|Hidden Valley/.test(body), path).toBe(
        shown && !path.endsWith('.xml'),
      )
    }
    const post = await html(address)
    expect(post.includes('<meta name="robots" content="noindex"')).toBe(!shown)
    expect(post.includes('application/ld+json')).toBe(shown)
    expect(post).toContain('property="og:title"')
  }
  await expectListed(false)
  const publicPost = await html(listed)
  expect(publicPost).toContain('application/ld+json')
  expect(publicPost).not.toContain('content="noindex"')

  // The previews in the settings show what visitors see.
  await page.goto('/settings/careers')
  await expect(
    page.getByRole('main').getByText('Public Cook').first(),
  ).toBeVisible()
  await expect(
    page
      .getByRole('main')
      .getByText(/Hidden Chef|Secret Kitchen|Hidden Valley/),
  ).toHaveCount(0)

  // The team sees which job it is, and texts that fit it.
  await page.goto('/dashboard/jobs')
  await expect(
    page.getByRole('rowheader', { name: /Hidden Chef/ }),
  ).toContainText('Unlisted')
  await expect(
    page.getByRole('rowheader', { name: /Public Cook/ }),
  ).not.toContainText('Unlisted')
  await page
    .getByRole('main')
    .getByRole('link', { name: 'Hidden Chef' })
    .click()
  await page.getByRole('link', { name: 'Applicants', exact: true }).click()
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: 'Copy job link' }).click()
  await expect(page.getByText('Copied the job link')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    address,
  )
  await expect(badge(page)).toBeVisible()
  const dialog = page.getByRole('alertdialog')
  for (const [item, text] of [
    ['Close job', 'Its link stops working for the public'],
    ['Archive job', "The job's link stops working for the public"],
  ] as const) {
    await page.getByRole('button', { name: 'More' }).click()
    await page.getByRole('menuitem', { name: item }).click()
    await expect(dialog).toContainText(text)
    await expect(dialog).not.toContainText('careers page')
    await page.getByRole('button', { name: 'Keep it open' }).click()
  }

  // Applying works as for any other job.
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(address)
  await expect(visitor.getByText(/unlisted/i)).toHaveCount(0)
  const email = uniqueEmail('invited')
  await visitor.getByLabel('Full name').fill('Ivy Invited')
  await visitor.getByLabel('Email').fill(email)
  await visitor.getByLabel(/Resume/).setInputFiles({
    name: 'cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
  await agreeBox(visitor).check()
  await visitor.waitForTimeout(3000)
  await visitor.getByRole('button', { name: 'Send application' }).click()
  await expect(
    visitor.getByRole('heading', { name: 'Thank you for applying' }),
  ).toBeVisible()
  expect(await emailedLink('open', email, 'We got your application')).toBe(
    address,
  )
  await emailedLink('open', owner, 'New application')
  await page.reload()
  await expect(page.getByText('Ivy Invited')).toBeVisible()

  // Listing it, and taking it off again, keeps the address.
  await page.goto(details)
  await visibility(page, 'Public').check()
  await expect(save).toBeEnabled()
  await save.click()
  await expect(
    page.getByText('Saved. Your careers page is up to date.'),
  ).toBeVisible()
  await expectListed(true)
  await visibility(page, 'Unlisted').check()
  await save.click()
  await expect(
    page.getByText('Saved. Only people with the link can find this job.'),
  ).toBeVisible()
  await expectListed(false)

  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  await expect(badge(page)).toBeVisible()
  expect((await request.get(address)).status()).toBe(404)
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Reopen job' }).click()
  await expect(page.getByText('Job reopened')).toBeVisible()
  await expectListed(false)
})

test('with only unlisted jobs, the public lists are empty', async ({
  page,
  request,
}) => {
  await signUpWithCompany(page, 'Owner', 'All Quiet')
  await createDraft(page, 'Ghost Writer', 'Write unseen')
  await visibility(page, 'Unlisted').check()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
  await publishDraft(page)

  for (const path of ['/jobs/all-quiet', '/embed/all-quiet']) {
    await page.goto(path)
    await expect(page.getByText('No open jobs right now')).toBeVisible()
  }
  const feed = await request.get('/api/public/all-quiet/jobs.json')
  expect(await feed.json()).toEqual({ jobs: [] })
  const sitemap = await (
    await request.get('/jobs/all-quiet/sitemap.xml')
  ).text()
  expect(sitemap.match(/<loc>/g)).toHaveLength(1)
})

test('the job form fits any visibility, also on a keyboard', async ({
  page,
}) => {
  await signUpWithCompany(page, 'Owner', 'Quiet Keys')
  const text = page.getByText('The first things people see about this job.')
  await page.goto('/dashboard/jobs/new')
  await expect(text).toBeVisible()
  await publishJob(page, 'Night Baker')
  const save = page.getByRole('button', { name: 'Save changes' })

  for (const [start, end, key] of [
    ['Public', 'Unlisted', 'ArrowDown'],
    ['Unlisted', 'Public', 'ArrowUp'],
  ] as const) {
    for (const [width, height] of [
      [1280, 720],
      [375, 667],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.reload()
      await expect(visibility(page, start)).toBeChecked()
      await expect(
        page.getByLabel('Time zone').getByRole('option').nth(5),
      ).toBeAttached()
      await expect(text).toBeVisible()
      const expectAbove = async (name: typeof start) => {
        await expect(visibility(page, name)).toBeFocused()
        const explanation = visibility(page, name).locator(':scope + span')
        const bar = save.locator('../..')
        await expect(async () => {
          const box = (await explanation.boundingBox())!
          expect(box.y).toBeGreaterThanOrEqual(0)
          expect(box.y + box.height).toBeLessThanOrEqual(
            (await bar.boundingBox())!.y,
          )
        }).toPass({ timeout: 2000 })
      }
      await page.evaluate(() => scrollTo(0, 0))
      await page.getByLabel('Period').focus()
      await page.evaluate(() => scrollTo(0, 0))
      await page.keyboard.press('Tab')
      await expectAbove(start)
      await page.keyboard.press(key)
      await expect(page.getByText(/^You have unsaved changes/)).toBeVisible()
      await expectAbove(end)
    }
    await save.click()
    await expect(page.getByText('Changes saved')).toBeVisible()
  }
})
