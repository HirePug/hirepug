import type { Locator, Page } from '@playwright/test'
import {
  addCandidate,
  comeBack,
  composer,
  createDraft,
  expect,
  holdReload,
  holdSending,
  loseAnswer,
  openTab,
  queryDatabase,
  signUpWithCompany,
  test,
} from './fixtures.ts'

// The limit on emails to candidates of HirePug Cloud. A trial has 2 a day here,
// see playwright.config.ts.

const usedUp =
  'Your company has used its 2 emails to candidates for today. It can send more after midnight UTC.'
const refusal = `Nothing was sent or saved. ${usedUp}`

const message = (page: Page) =>
  composer(page).getByRole('textbox', { name: 'Message' })
const send = (page: Page) =>
  composer(page).getByRole('button', { name: 'Send' })
const line = (page: Page, text: string) =>
  composer(page).getByText(text, { exact: true })

/** As if teammates had sent this many today. */
const setCount = (company: string, count: number) =>
  queryDatabase(
    'billing',
    `insert into email_count (organization_id, day, count)
     select id, (now() at time zone 'utc')::date, $2::int
     from organization where name = $1
     on conflict (organization_id, day) do update set count = excluded.count`,
    [company, String(count)],
  )

async function openCandidate(page: Page, company: string) {
  await signUpWithCompany(page, 'Olga Owner', company)
  await createDraft(page, 'Baker', 'Bread')
  await addCandidate(page, 'Rosa Rye')
}

const toasts = (page: Page) =>
  page.locator('[data-sonner-toast][data-type="error"]')

/** Each is wholly inside the part of the dialog that shows. */
async function expectInView(dialog: Locator, parts: Locator[]) {
  for (const part of parts) {
    await expect(part).toBeInViewport({ ratio: 1 })
    const [outer, inner] = [
      await dialog.boundingBox(),
      await part.boundingBox(),
    ]
    expect(inner!.y).toBeGreaterThanOrEqual(outer!.y)
    expect(inner!.y + inner!.height).toBeLessThanOrEqual(
      outer!.y + outer!.height,
    )
  }
}

async function expectNoSidewaysScroll(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  )
}

test('there is no number with billing off', async ({ page }) => {
  await openCandidate(page, 'Limitless Letters')
  await openTab(page, 'Emails')
  await expect(send(page)).toBeVisible()
  await expect(composer(page)).not.toContainText('emails to candidates')
})

test.describe('with billing on', () => {
  test.use({ baseURL: 'http://localhost:3105' })

  test('the composer shows what is left, and keeps what is refused', async ({
    page,
  }) => {
    await openCandidate(page, 'Capped Composer')
    await openTab(page, 'Emails')
    await expect(
      line(
        page,
        '2 of 2 emails to candidates left today, for your whole company.',
      ),
    ).toBeVisible()
    await composer(page).getByLabel('Subject').fill('Hello')
    await message(page).fill('First')
    await send(page).click()
    await expect(
      line(
        page,
        '1 of 2 emails to candidates left today, for your whole company.',
      ),
    ).toBeVisible()

    // A teammate sends the last one while this page is open.
    await setCount('Capped Composer', 2)
    await composer(page).getByLabel('Subject').fill('Again')
    await message(page).fill('Second')
    await send(page).click()
    await expect(composer(page).getByRole('alert')).toHaveText(refusal)
    await expect(line(page, usedUp)).toHaveCount(0)
    await expect(composer(page).getByLabel('Subject')).toHaveValue('Again')
    await expect(message(page)).toHaveValue('Second')
    await expect(send(page)).toBeFocused()
    await expectNoSidewaysScroll(page)

    // The next day, on the same page, when someone comes back to the tab.
    await setCount('Capped Composer', 0)
    const twoLeft = line(
      page,
      '2 of 2 emails to candidates left today, for your whole company.',
    )
    await expect(async () => {
      await page.evaluate(() =>
        window.dispatchEvent(new Event('visibilitychange')),
      )
      await expect(twoLeft).toBeVisible({ timeout: 500 })
    }).toPass()
    await expect(composer(page).getByRole('alert')).toHaveCount(0)
    await expect(composer(page).getByLabel('Subject')).toHaveValue('Again')
    await expect(message(page)).toHaveValue('Second')

    // Any other error says nothing about the number.
    await page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    )
    await send(page).click()
    await expect(composer(page).getByRole('alert')).toContainText(
      'could not be reached',
    )
    await expect(twoLeft).toBeVisible()
    await page.unroute('**/_serverFn/**')
    await send(page).click()
    await expect(message(page)).toHaveValue('')
    await expect(composer(page).getByRole('alert')).toHaveCount(0)
  })

  test('at the limit, people can be rejected and invited without an email', async ({
    page,
  }) => {
    await openCandidate(page, 'Capped Kitchen')
    await setCount('Capped Kitchen', 2)
    await page.reload()
    await openTab(page, 'Emails')
    await expect(line(page, usedUp)).toBeVisible()

    const dialog = page.getByRole('dialog')
    await page.getByRole('button', { name: 'Add interview' }).click()
    await dialog.getByLabel('Date', { exact: true }).fill('2099-01-05')
    await dialog.getByLabel('Start time').fill('14:00')
    const invite = dialog.getByRole('checkbox', { name: /Email the candidate/ })
    await invite.check()
    const alert = dialog.getByRole('alert')
    // Used up while the email is read, which counted for nothing.
    await setCount('Capped Kitchen', 1)
    await dialog.getByRole('button', { name: 'Next: Preview' }).click()
    const sendIt = dialog.getByRole('button', { name: 'Send and save' })
    await expect(sendIt).toBeVisible()
    await setCount('Capped Kitchen', 2)
    await sendIt.click()
    await expect(alert).toHaveText(
      `${refusal} You can still save it without an email.`,
    )
    await expect(sendIt).toBeFocused()
    await dialog.getByRole('button', { name: 'Back' }).click()
    await expect(alert).toHaveCount(0)
    const button = (name: string) =>
      dialog.getByRole('button', { name, exact: true })
    for (const [width, box] of [
      [1280, '1152px'],
      [375, '343px'],
    ] as const) {
      await page.setViewportSize({ width, height: 800 })
      // Its size changes gradually.
      await expect(dialog).toHaveCSS('width', box)
      for (const enter of [false, true]) {
        if (enter) await dialog.getByLabel('Start time').press('Enter')
        else await button('Next: Preview').click()
        await expect(alert).toHaveText(
          `${refusal} You can still save it without an email.`,
        )
        await expect(button('Next: Preview')).toBeEnabled()
        await expectInView(dialog, [
          alert,
          button('Cancel'),
          button('Next: Preview'),
        ])
        await expect(
          enter ? dialog.getByLabel('Start time') : button('Next: Preview'),
        ).toBeFocused()
      }
    }
    await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue(
      '2099-01-05',
    )
    await expectNoSidewaysScroll(page)
    await invite.uncheck()
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Interview saved')).toBeVisible()
    await expect(dialog).toHaveCount(0)

    await page.getByRole('button', { name: 'Reject…' }).click()
    await dialog.getByLabel('Send rejection email').check()
    await dialog.getByRole('button', { name: 'Next: write email' }).click()
    const text = dialog.getByRole('textbox', { name: 'Message' })
    await text.fill('No thanks')
    for (const [width, box] of [
      [1280, '480px'],
      [375, '343px'],
    ] as const) {
      await page.setViewportSize({ width, height: 800 })
      // Its size changes gradually.
      await expect(dialog).toHaveCSS('width', box)
      for (const enter of [false, true]) {
        if (enter) await dialog.getByLabel('Subject').press('Enter')
        else await button('Reject and send').click()
        await expect(alert).toHaveText(
          `${refusal} You can still reject them without an email.`,
        )
        await expect(button('Reject and send')).toBeEnabled()
        await expectInView(dialog, [
          alert,
          button('Back'),
          button('Reject and send'),
        ])
      }
    }
    await expect(toasts(page)).toHaveCount(0)
    // A floating note would be gone by now.
    await page.waitForTimeout(7000)
    await expect(alert).toContainText(refusal)
    await expect(text).toHaveValue('No thanks')
    await expectNoSidewaysScroll(page)
    await button('Back').click()
    await expect(alert).toHaveCount(0)
    await dialog.getByLabel('Send rejection email').uncheck()
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText('Rejected', { exact: true })).not.toHaveCount(0)
  })

  test('rejecting more people than there are emails left changes nobody', async ({
    page,
  }) => {
    await openCandidate(page, 'Capped Crowd')
    await page.getByRole('link', { name: 'Baker' }).click()
    await addCandidate(page, 'Wanda Wheat')
    await setCount('Capped Crowd', 1)
    await page.getByRole('link', { name: 'Baker' }).click()
    await page.getByRole('button', { name: 'Table' }).click()
    await page.getByLabel('Select all on this page').check()
    await page.getByRole('button', { name: 'Reject…' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Send rejection email').check()
    await dialog.getByRole('button', { name: 'Next: write email' }).click()
    await dialog.getByRole('button', { name: 'Reject and send' }).click()
    await expect(dialog.getByRole('alert')).toHaveText(
      'Nothing was sent or saved. This needs 2 emails to candidates, and your company has 1 left today. It can send more after midnight UTC. You can still reject them without an email.',
    )
    await expect(toasts(page)).toHaveCount(0)
    expect(
      await queryDatabase(
        'billing',
        `select distinct application.status from application
         join organization on organization.id = organization_id
         join job on job.id = job_id
         where organization.name = $1 and not is_sample`,
        ['Capped Crowd'],
      ),
    ).toEqual([{ status: 'active' }])
    await dialog.getByRole('button', { name: 'Back' }).click()
    await dialog.getByLabel('Send rejection email').uncheck()
    await dialog.getByRole('button', { name: 'Reject', exact: true }).click()
    await expect(page.getByText('2 candidates rejected')).toBeVisible()
  })

  /** A job's table with two people, both selected, and the dialog to write to
   * them. Wanda is the first. */
  async function writeToTwo(page: Page, company: string, used: number) {
    await openCandidate(page, company)
    await page.getByRole('link', { name: 'Baker' }).click()
    await addCandidate(page, 'Wanda Wheat')
    await setCount(company, used)
    await page.getByRole('link', { name: 'Baker' }).click()
    await page.getByRole('button', { name: 'Table' }).click()
    await page.getByLabel('Select all on this page').check()
    await page.getByRole('button', { name: 'Send email…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Write to 2 candidates' })
    await dialog.getByLabel('Subject').fill('Delay')
    await dialog
      .getByRole('textbox', { name: 'Message' })
      .fill('Hi [full name]')
    return { dialog, send: dialog.getByRole('button', { name: 'Send' }) }
  }
  const box = (page: Page, name: string) => page.getByLabel(`Select ${name}`)
  const countOf = (company: string) =>
    queryDatabase(
      'billing',
      `select count from email_count join organization
         on organization.id = organization_id where name = $1`,
      [company],
    )

  test('an email to several people goes to as many as the limit allows', async ({
    page,
  }) => {
    const { dialog, send: button } = await writeToTwo(page, 'Capped Mailing', 1)
    await expect(dialog).toContainText(
      '1 of 2 emails to candidates left today, for your whole company. Only the first of the 2 people you selected gets this email, in the order of the table. For the other one it is marked "Not sent: daily limit".',
    )
    await expectNoSidewaysScroll(page)
    expect(
      await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBe(0)
    await button.click()
    await expect(
      page.getByText(
        '1 of 2 emails queued. The other one was not sent: daily limit.',
      ),
    ).toBeVisible()
    await expect(box(page, 'Wanda Wheat')).not.toBeChecked()
    await expect(box(page, 'Rosa Rye')).toBeChecked()
    expect(await countOf('Capped Mailing')).toEqual([{ count: 2 }])

    await page.getByRole('link', { name: 'Rosa Rye' }).click()
    await expect(
      page.getByText('Olga Owner wrote an email: Delay Not sent: daily limit'),
    ).toBeVisible()
    await openTab(page, 'Emails')
    await expect(
      page.getByRole('tabpanel', { name: 'Emails' }).getByRole('listitem'),
    ).toContainText(/Hi Rosa Rye.*Not sent: daily limit/)
    await expectNoSidewaysScroll(page)
  })

  test('a second press after a lost answer counts nothing twice', async ({
    page,
  }) => {
    const company = 'Capped Echo'
    const { dialog, send: button } = await writeToTwo(page, company, 1)
    const alert = dialog.getByRole('alert').last()
    await loseAnswer(page, 'Hi [full name]')
    await button.click()
    await expect(alert).toContainText('Trying again does not send it twice.')
    // It can have been saved, so the page does not say that nobody gets it.
    await expect(dialog).toContainText(usedUp)
    await expect(dialog).not.toContainText('Nobody gets this email now')
    const { release } = await holdSending(page)
    await button.click()
    await expect(button).toHaveText('Sending…')
    await expect(dialog).toContainText(usedUp)
    await expect(dialog).not.toContainText('Nobody gets this email now')
    release()
    await expect(
      page.getByText(
        '1 of 2 emails queued. The other one was not sent: daily limit.',
      ),
    ).toBeVisible()
    await expect(box(page, 'Wanda Wheat')).not.toBeChecked()
    await expect(box(page, 'Rosa Rye')).toBeChecked()
    expect(await countOf(company)).toEqual([{ count: 2 }])
    await page.unroute('**/_serverFn/**')

    // The longest error, on a phone.
    await setCount(company, 1)
    await page.reload()
    await page.setViewportSize({ width: 375, height: 800 })
    await page.getByLabel('Select all on this page').check()
    await page.getByRole('button', { name: 'Send email…' }).click()
    await dialog.getByLabel('Subject').fill('Delay')
    const text = dialog.getByRole('textbox', { name: 'Message' })
    await text.fill('One more')
    await loseAnswer(page, 'One more')
    await button.click()
    await expect(alert).toContainText('Trying again does not send it twice.')
    await text.fill('One more day')
    await button.click()
    await expect(alert).toHaveText(
      'The first version was already saved: 1 of 2 emails queued. The other one was not sent: daily limit. Your changes were not sent. To send them as a new email, press Send again.',
    )
    await expect(button).toBeEnabled()
    await expectInView(dialog, [alert, button])
    await expectNoSidewaysScroll(page)
    expect(
      await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBe(0)
  })

  test('the buttons stay in view on a phone when a lost answer used up the limit', async ({
    page,
  }) => {
    const { dialog, send: button } = await writeToTwo(page, 'Capped Pocket', 0)
    await page.setViewportSize({ width: 375, height: 800 })
    // The dialog follows gradually.
    await expect
      .poll(async () => (await dialog.boundingBox())!.height)
      .toBe(720)
    // The new number comes after the error.
    const release = await holdReload(page)
    await loseAnswer(page, 'Hi [full name]')
    await button.click()
    await expect(dialog.getByRole('alert').last()).toContainText(
      'Trying again does not send it twice.',
    )
    release()
    await expect(dialog).toContainText(usedUp)
    await expectInView(dialog, [
      dialog.getByRole('button', { name: 'Cancel' }),
      button,
    ])
  })

  test('the first of the selected people gets the last email', async ({
    page,
  }) => {
    const company = 'Capped Choice'
    await openCandidate(page, company)
    for (const name of ['Wanda Wheat', 'Theo Toast']) {
      await page.getByRole('link', { name: 'Baker' }).click()
      await addCandidate(page, name)
    }
    await setCount(company, 1)
    await page.getByRole('link', { name: 'Baker' }).click()
    await page.getByRole('button', { name: 'Table' }).click()
    // Theo is in the top row.
    await box(page, 'Rosa Rye').check()
    await box(page, 'Wanda Wheat').check()
    await page.getByRole('button', { name: 'Send email…' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText(
      'Only the first of the 2 people you selected gets this email, in the order of the table. For the other one it is marked "Not sent: daily limit".',
    )
    await dialog.getByLabel('Subject').fill('Delay')
    await dialog.getByRole('textbox', { name: 'Message' }).fill('Hi')
    await dialog.getByRole('button', { name: 'Send' }).click()
    await expect(box(page, 'Wanda Wheat')).not.toBeChecked()
    await expect(box(page, 'Rosa Rye')).toBeChecked()
  })

  test('with none left, an email to several people is only recorded', async ({
    page,
  }) => {
    const { dialog, send: button } = await writeToTwo(page, 'Capped Silence', 2)
    await expect(dialog).toContainText(
      `${usedUp} Nobody gets this email now. It is marked "Not sent: daily limit".`,
    )
    await button.click()
    await expect(toasts(page)).toHaveText('No email was sent: daily limit.')
    await expect(box(page, 'Wanda Wheat')).toBeChecked()
    await expect(box(page, 'Rosa Rye')).toBeChecked()
    expect(await countOf('Capped Silence')).toEqual([{ count: 2 }])
  })

  test('a failure is still said once the page is updated', async ({ page }) => {
    test.slow()
    const { send: button } = await writeToTwo(page, 'Capped Hush', 2)
    let loads = false
    await page.route('**/_serverFn/**', (route) =>
      loads || route.request().method() !== 'GET'
        ? route.fallback()
        : route.abort(),
    )
    await button.click()
    // The page asks a few times before it gives up.
    await expect(toasts(page)).toHaveText(
      'No email was sent: daily limit. This page could not be updated. Reload it to see the change.',
      { timeout: 20_000 },
    )
    loads = true
    await expect(async () => {
      await comeBack(page)
      await expect(toasts(page)).toHaveText('No email was sent: daily limit.', {
        timeout: 500,
      })
    }).toPass()
    const close = toasts(page).getByRole('button', { name: 'Close message' })
    await expect(close).toBeVisible()
    await close.click()
    await expect(toasts(page)).toHaveCount(0)
    await comeBack(page)
    await page.waitForLoadState('networkidle')
    await expect(toasts(page)).toHaveCount(0)
  })

  test('the message says what happened when a teammate was faster', async ({
    page,
  }) => {
    const { dialog, send: button } = await writeToTwo(page, 'Capped Race', 0)
    await expect(
      dialog.getByText(
        '2 of 2 emails to candidates left today, for your whole company.',
        { exact: true },
      ),
    ).toBeVisible()
    await setCount('Capped Race', 1)
    await button.click()
    await expect(
      page.getByText(
        '1 of 2 emails queued. The other one was not sent: daily limit.',
      ),
    ).toBeVisible()
  })

  test('a read-only company writes to nobody', async ({ page }) => {
    const { dialog, send: button } = await writeToTwo(page, 'Capped Lapse', 0)
    await queryDatabase(
      'billing',
      `update subscription set trial_ends_at = now() - interval '1 day'
       from organization where organization.id = organization_id and name = $1`,
      ['Capped Lapse'],
    )
    await button.click()
    await expect(dialog.getByRole('alert').last()).toHaveText(
      'This account is read-only until an owner chooses a plan.',
    )
    await expect(dialog.getByRole('textbox', { name: 'Message' })).toHaveValue(
      'Hi [full name]',
    )
    expect(await countOf('Capped Lapse')).toEqual([{ count: 0 }])
  })
})
