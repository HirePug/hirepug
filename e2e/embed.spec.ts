import {
  agreeBox,
  addTeammate,
  chooseDepartment,
  chooseLocation,
  closeJob,
  createDraft,
  expect,
  expectToFit,
  holdSending,
  leaveQuestion,
  newVisitor,
  publishDraft,
  publishJob,
  queryDatabase,
  script,
  shareDialog,
  signUpVerified,
  signUpWithCompany,
  test,
  uniqueEmail,
  website,
  widget,
} from './fixtures.ts'

test('a company website shows jobs and takes applications', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Window Shop')
  await createDraft(page, 'Glazier', 'Fit windows')
  await page.getByRole('textbox', { name: 'Description' }).click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.getByRole('button', { name: 'Link', exact: true }).click()
  await page.getByLabel('Address').fill(`${baseURL}/sign-in`)
  await page.getByRole('button', { name: 'Save link' }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  await publishDraft(page)
  using site = await website(
    `<div style="height: 1500px">Our story</div>${script(baseURL, 'data-org="window-shop"')}`,
  )
  const visitor = await newVisitor(browser)
  await visitor.goto(site.url)
  const frame = widget(visitor)
  await expect(frame.getByRole('link', { name: 'Powered by' })).toBeVisible()
  await expectToFit(frame)

  await frame.getByRole('link', { name: /Glazier/ }).click()
  await expect(frame.getByText('Fit windows')).toBeVisible()
  await expectToFit(frame)

  // The first problem is far above the button, and scrolls into view.
  const button = frame.getByRole('button', { name: 'Send application' })
  await button.click()
  await expect(frame.getByText('Enter your name.')).toBeInViewport()
  await expect(frame.getByLabel('Full name')).toBeFocused()
  await expectToFit(frame)

  const email = uniqueEmail('embedded')
  await frame.getByLabel('Full name').fill('Wendy Window')

  // Most websites refuse to open inside an iframe, so links must leave it.
  const popup = visitor.waitForEvent('popup')
  await frame.getByRole('link', { name: 'Fit windows' }).click()
  await (await popup).close()
  await expect(frame.getByLabel('Full name')).toHaveValue('Wendy Window')

  // Only the widget itself may resize its iframe.
  await visitor.evaluate(() => {
    window.postMessage({ type: 'hirepug', height: 9999 }, '*')
  })
  await expectToFit(frame)
  await frame.getByLabel('Email').fill(email)
  await frame.getByLabel(/Resume/).setInputFiles({
    name: 'cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
  await agreeBox(frame).check()
  const keep = frame.getByRole('checkbox', {
    name: 'Keep my details for future openings (optional)',
  })
  await expect(keep).not.toBeChecked()
  await keep.check()
  await visitor.waitForTimeout(3000)
  await button.click()
  await expect(
    frame.getByRole('heading', { name: 'Thank you for applying' }),
  ).toBeInViewport()
  // Email may not be set up, so the page must not promise one.
  await expect(frame.getByText(/confirmation|sent you/)).toHaveCount(0)
  await expectToFit(frame)
  expect(visitor.url()).toBe(site.url)
  await frame.getByRole('link', { name: 'Back to all jobs' }).click()
  await expect(frame.getByRole('link', { name: /Glazier/ })).toBeVisible()

  await page.getByRole('link', { name: 'Applicants' }).click()
  await page.getByRole('button', { name: 'Table' }).click()
  await expect(page.getByRole('row', { name: email })).toContainText('Widget')
  expect(
    await queryDatabase(
      'open',
      `select retention_consent_at is not null as agreed from candidate
       where email = $1`,
      [email],
    ),
  ).toEqual([{ agreed: true }])

  // A closed job disappears.
  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  await frame.getByRole('link', { name: /Glazier/ }).click()
  await expect(frame.getByText('This job is no longer open')).toBeVisible()
  await frame.getByRole('link', { name: 'Back to all jobs' }).click()
  await expect(frame.getByText('No open jobs right now')).toBeVisible()
})

test('an application that fails takes no focus from the website around it', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Quiet Frames')
  await publishJob(page, 'Glazier')
  using site = await website(
    `<input aria-label="Search">${script(baseURL, 'data-org="quiet-frames"')}`,
  )
  const visitor = await newVisitor(browser)
  await visitor.goto(site.url)
  const frame = widget(visitor)
  await frame.getByRole('link', { name: /Glazier/ }).click()
  await frame.getByLabel('Full name').fill('Wendy Window')
  await frame.getByLabel('Email').fill(uniqueEmail('quiet'))
  await frame.getByLabel(/Resume/).setInputFiles({
    name: 'cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
  await agreeBox(frame).check()
  let held = Promise.withResolvers<void>()
  await visitor.route('**/_serverFn/**', async (route) => {
    if (route.request().method() === 'GET') return route.fallback()
    await held.promise
    await route.abort()
  })
  const send = frame.getByRole('button', { name: 'Send application' })
  const failed = frame.getByText('HirePug could not be reached.')

  await send.click()
  await expect(frame.getByRole('button', { name: 'Sending…' })).toBeDisabled()
  held.resolve()
  await expect(failed).toBeVisible()
  await expect(send).toBeFocused()

  held = Promise.withResolvers<void>()
  await send.click()
  await expect(frame.getByRole('button', { name: 'Sending…' })).toBeDisabled()
  const search = visitor.getByLabel('Search')
  await search.click()
  held.resolve()
  await expect(failed).toBeVisible()
  await expect(send).toBeEnabled()
  await expect(search).toBeFocused()
})

test('the question before leaving is where the visitor looks', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Owner', 'Tall Frames')
  await publishJob(page, 'Glazier', 'Fit windows. '.repeat(600))
  using site = await website(
    `<div style="height: 1500px">Our story</div>${script(baseURL, 'data-org="tall-frames" data-theme="dark"')}<div style="height: 1500px">More</div>`,
  )
  const visitor = await newVisitor(browser)
  await visitor.setViewportSize({ width: 375, height: 700 })
  await visitor.goto(site.url)
  const frame = widget(visitor)
  const job = frame.getByRole('link', { name: /Glazier/ })
  const back = frame.getByRole('link', { name: 'Back to all jobs' })
  const question = leaveQuestion(frame)
  const stay = question.getByRole('button', { name: 'Stay' })
  await job.click()
  await frame.getByLabel('Full name').fill('Wendy Window')
  await frame.getByLabel('Email').fill(uniqueEmail('tall'))
  await frame.getByLabel(/Resume/).setInputFiles({
    name: 'cv.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
  await agreeBox(frame).check()
  await visitor.waitForTimeout(3000)
  let sending = await holdSending(visitor)
  await frame.getByRole('button', { name: 'Send application' }).click()
  await expect(frame.getByRole('button', { name: 'Sending…' })).toBeDisabled()

  const iframe = visitor.locator('iframe')
  const { height } = (await iframe.boundingBox())!
  expect(height).toBeGreaterThan(2000)
  const scrollTo = (y: number) =>
    visitor.evaluate((top) => window.scrollTo(0, top), y)
  const top = 1500
  // In the middle, at either end, and with too little or nothing in view.
  for (const y of [
    top + height / 2,
    top,
    top + height - 700,
    top - 650,
    top + height - 50,
    0,
    top + height + 200,
  ]) {
    await scrollTo(y)
    await visitor.evaluate(() => history.back())
    await expect(question, `${y}`).toBeInViewport({ ratio: 1 })
    const box = (await question.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(375)
    expect(box.height).toBeLessThan(280)
    await stay.click()
    await expect(question).toHaveCount(0)
  }
  await back.click()
  await expect(question).toBeInViewport({ ratio: 1 })
  await expect(question).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(question).toHaveCSS('color', 'rgb(47, 23, 14)')
  sending.fail()
  await expect(question).toHaveCount(0)
  // Far below the link.
  const failed = frame.getByText('HirePug could not be reached.')
  const again = frame.getByRole('button', { name: 'Send application' })
  await expect(failed).toBeInViewport({ ratio: 1 })

  // It fails after Stay, with the visitor at the link, or with the button at the
  // very top of the window.
  for (const place of ['link', 'button']) {
    sending = await holdSending(visitor)
    await again.click()
    await back.click()
    await stay.click()
    await expect(back).toBeFocused()
    if (place === 'button') {
      const { y } = (await frame
        .getByRole('button', { name: 'Sending…' })
        .boundingBox())!
      await visitor.evaluate((by) => window.scrollBy(0, by), y)
    }
    sending.fail()
    await expect(failed).toBeInViewport({ ratio: 1 })
    // Scrolling rounds to whole pixels.
    await expect(again).toBeInViewport({ ratio: 0.95 })
    await expect(again).toBeFocused()
  }

  // Nobody was asked, and the button gets the focus back. The website stays where
  // the visitor scrolled to.
  sending = await holdSending(visitor)
  await again.press('Enter')
  await expect(frame.getByRole('button', { name: 'Sending…' })).toBeDisabled()
  await scrollTo(0)
  sending.fail()
  await expect(again).toBeFocused()
  expect(await visitor.evaluate(() => window.scrollY)).toBe(0)

  sending = await holdSending(visitor)
  await again.click()
  await back.click()
  sending.release()
  await expect(
    frame.getByRole('heading', { name: 'Thank you for applying' }),
  ).toBeInViewport()
  await expect(question).toHaveCount(0)
})

test.describe('with a mail server configured', () => {
  const baseURL = 'http://localhost:3102'
  test.use({ baseURL })

  test('the widget makes room for the form that emails the link', async ({
    page,
    browser,
  }) => {
    await signUpVerified(page, 'Later Frames')
    await publishJob(page, 'Glazier')
    using site = await website(
      `<div style="height: 300px">Our story</div>${script(baseURL, 'data-org="later-frames"')}<div style="height: 1500px">More</div>`,
    )
    const visitor = await newVisitor(browser)
    await visitor.goto(site.url)
    const frame = widget(visitor)
    await frame.getByRole('link', { name: /Glazier/ }).click()
    await frame.getByLabel('Full name').fill('Wendy Window')
    const toggle = frame.getByRole('button', { name: 'Email me this link' })
    await toggle.scrollIntoViewIfNeeded()
    await expectToFit(frame)
    const height = async () =>
      (await visitor.locator('iframe').boundingBox())!.height
    const closed = await height()
    const scrolled = await visitor.evaluate(() => window.scrollY)

    await toggle.click()
    const field = frame.getByLabel('Email address')
    await expect(field).toBeFocused()
    await expectToFit(frame)
    expect(await height()).toBeGreaterThan(closed)
    await field.press('Enter')
    await expect(frame.getByText('Enter a valid email address.')).toBeVisible()
    await expectToFit(frame)

    await toggle.click()
    await expect(field).toHaveCount(0)
    await expect(toggle).toBeFocused()
    await expectToFit(frame)
    expect(await height()).toBe(closed)
    expect(await visitor.evaluate(() => window.scrollY)).toBe(scrolled)
    await expect(frame.getByLabel('Full name')).toHaveValue('Wendy Window')
  })

  test('a button that is hard to see in the dark widget has a line around it', async ({
    page,
    browser,
  }) => {
    await signUpVerified(page, 'Button Lines')
    const job = new URL(await publishJob(page, 'Painter')).pathname
    const embedded = job.replace('/jobs/', '/embed/')
    const visitor = await newVisitor(browser, baseURL)
    const line = 'rgb(242, 244, 246) 0px 0px 0px 1px inset'
    const sizes: unknown[] = []
    for (const [brand, address, shadow] of [
      ['#14213d', `${embedded}?theme=dark`, line],
      ['#fed294', `${embedded}?theme=dark`, ''],
      ['#14213d', embedded, ''],
      ['#fed294', embedded, ''],
      ['#14213d', job, ''],
      ['#fed294', job, ''],
    ] as const) {
      await queryDatabase(
        'verify',
        'update organization set brand_color = $1 where slug = $2',
        [brand, 'button-lines'],
      )
      await visitor.goto(address)
      await visitor.getByRole('button', { name: 'Email me this link' }).click()
      for (const name of ['Send link', 'Send application']) {
        const button = visitor.getByRole('button', { name })
        await expect(button).toBeEnabled()
        const { shown, size } = await button.evaluate((element) => {
          const { boxShadow } = getComputedStyle(element)
          const { width, height } = element.getBoundingClientRect()
          return {
            // Tailwind lists its other shadows too, which cannot be seen.
            shown: boxShadow
              .split(/, (?=rgb)/)
              .filter((part) => !/^(none|rgba\(0, 0, 0, 0\))/.test(part))
              .join(),
            size: { name: element.textContent, width, height },
          }
        })
        expect(shown, `${brand} ${address} ${name}`).toBe(shadow)
        if (address.includes('dark')) sizes.push(size)
      }
    }
    expect(sizes.slice(0, 2)).toEqual(sizes.slice(2))
  })
})

test('the options choose the place, the jobs, the theme and the tab', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Many Options')
  for (const [title, department] of [
    ['Cook', 'R&D'],
    ['Waiter', 'Service'],
  ] as const) {
    await createDraft(page, title, 'Text')
    await chooseDepartment(page, department)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
    await publishDraft(page)
  }

  // Choosing the options in the settings gives the code to paste.
  await page.goto('/settings/careers')
  await page.getByRole('button', { name: 'Dark' }).click()
  const opens = page.getByRole('group', { name: 'Where a job opens' })
  // Saved at once: widgets already on websites follow it too.
  await opens.getByRole('button', { name: 'Careers page' }).click()
  await expect(
    page.getByText(/Jobs now open on your careers page/),
  ).toBeVisible()
  await page.getByLabel('Show this department first').selectOption('R&D')
  const preview = page.getByRole('region', { name: 'Jobs in the preview' })
  await expect(preview.getByText('Cook')).toBeVisible()
  await expect(preview.getByText('Waiter')).toHaveCount(0)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: 'Copy code' }).click()
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
  const snippet = await page.evaluate(() => navigator.clipboard.readText())

  using site = await website(
    `${snippet.replace(' async', ' data-target="#jobs" async')}<h1>Work here</h1><div id="jobs"></div>`,
  )
  const visitor = await newVisitor(browser)
  await visitor.goto(site.url)
  await expect(visitor.locator('#jobs iframe')).toHaveCount(1)
  const frame = widget(visitor)
  const job = frame.getByRole('link', { name: /Cook/ })
  await expect(job).toBeVisible()
  await expect(frame.getByText('Waiter')).toHaveCount(0)
  await expect(job).toHaveCSS('color', 'rgb(242, 244, 246)')
  const tab = visitor.waitForEvent('popup')
  await job.click()
  await expect(await tab).toHaveURL(`${baseURL}/jobs/many-options/cook`)
  await expect(frame.getByRole('link', { name: /Cook/ })).toBeVisible()

  // Options and filters survive opening a job and coming back.
  await opens.getByRole('button', { name: 'In the widget' }).click()
  await expect(page.getByText(/Jobs now open in the widget/)).toBeVisible()
  using inline = await website(
    script(baseURL, 'data-org="many-options" data-department="Service"'),
  )
  await visitor.goto(inline.url)
  await frame.getByRole('link', { name: /Waiter/ }).click()
  await frame.getByRole('link', { name: 'Back to all jobs' }).click()
  await expect(frame.getByLabel('Department')).toHaveValue('Service')
  await frame.getByLabel('Department').selectOption('')
  await expect(frame.getByRole('link', { name: /Cook/ })).toBeVisible()
})

test('a title of one long word can be read in full on a narrow screen', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Long Words')
  const title =
    'Rindfleischetikettierungsueberwachungsaufgabenuebertragungsgesetzhelf'
  expect(title).toHaveLength(69)
  const job = new URL(await publishJob(page, title)).pathname
  const visitor = await newVisitor(browser, baseURL)
  for (const [width, path, search] of [
    [355, job.replace('/jobs/', '/embed/'), 'theme=dark'],
    [375, job, ''],
  ] as const) {
    await visitor.setViewportSize({ width, height: 800 })
    for (const address of [
      `${path.slice(0, path.lastIndexOf('/'))}?${search}`,
      `${path}?${search}&applied=true`,
    ]) {
      await visitor.goto(address)
      const text = visitor.getByText(title)
      await expect(text).toBeVisible()
      const box = (await text.boundingBox())!
      expect(box.x + box.width, address).toBeLessThanOrEqual(width)
      expect(
        await visitor.evaluate(() => document.documentElement.scrollWidth),
        address,
      ).toBe(width)
    }
  }
})

test('long words of a job break in their column on a narrow screen', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Broken Words')
  const job = new URL(await publishJob(page, 'Speller')).pathname
  const name = 'Rindfleischetikettierungsueberwachungsaufgabengese'
  expect(name).toHaveLength(50)
  const link = `https://example.com/${'path'.repeat(20)}`
  expect(link).toHaveLength(100)
  const question = `${'Donaudampfschifffahrt'.repeat(3).slice(0, 59)}?`
  expect(question).toHaveLength(60)
  const visitor = await newVisitor(browser, baseURL)
  await visitor.setViewportSize({ width: 375, height: 800 })
  for (const [company, description, label, long] of [
    [name, '', 'Why?', name],
    ['Broken Words', `<p><a href="${link}">${link}</a></p>`, 'Why?', link],
    ['Broken Words', `<ul><li>${link}</li></ul>`, 'Why?', link],
    ['Broken Words', `<h2>${link}</h2>`, 'Why?', link],
    ['Broken Words', '', question, question],
  ] as const) {
    await queryDatabase(
      'open',
      `with company as (
         update organization set name = $1 where slug = 'broken-words' returning id
       ), described as (
         update job set description = $2
         where organization_id in (table company) returning id, organization_id
       ), old as (
         delete from job_question where organization_id in (table company)
       )
       insert into job_question (organization_id, job_id, label, type, options, required, position)
       select organization_id, id, $3, 'short_text', '{}', true, 1 from described`,
      [company, description, label],
    )
    for (const address of [job, job.replace('/jobs/', '/embed/')]) {
      await visitor.goto(address)
      const text = visitor.getByText(long).last()
      await expect(text).toBeVisible()
      expect(
        await visitor.evaluate(() => document.documentElement.scrollWidth),
        `${address} ${long}`,
      ).toBe(375)
      // Every line of it, not only its box.
      const right = await text.evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        return Math.max(
          ...[...range.getClientRects()].map((line) => line.right),
        )
      })
      expect(right, `${address} ${long}`).toBeLessThanOrEqual(375)
    }
  }
})

test('the widget is as tall as its content at any width', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Exact Frames')
  await publishJob(page, 'Frame maker for old and new paintings', 'Fit. ')
  using site = await website(script(baseURL, 'data-org="exact-frames"'))
  const visitor = await newVisitor(browser)
  await visitor.setViewportSize({ width: 716, height: 800 })
  await visitor.goto(site.url)
  const frame = widget(visitor)
  await frame.getByRole('link', { name: /Frame maker/ }).click()
  await expect(frame.getByLabel('Full name')).toBeVisible()
  const fractions: number[] = []
  for (let width = 700; width >= 300; width -= 50) {
    // The website has a margin of 8 pixels on either side.
    await visitor.setViewportSize({ width: width + 16, height: 800 })
    const sizes = () =>
      frame.locator('[data-embed]').evaluate((element) => ({
        width: innerWidth,
        content: element.getBoundingClientRect().height,
        room: innerHeight,
      }))
    await expect
      .poll(async () => {
        const { width: now, content, room } = await sizes()
        return now === width && room >= content && room < content + 2
      }, `${width}`)
      .toBe(true)
    fractions.push((await sizes()).content % 1)
  }
  // Without one of these, rounding to the nearest pixel would do.
  expect(fractions.some((part) => part > 0.01 && part < 0.5)).toBe(true)
})

test('the focus ring can be seen with any brand colour', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Ring Finders')
  const job = new URL(await publishJob(page, 'Jeweller')).pathname
  const widgetJob = `${job.replace('/jobs/', '/embed/')}?theme=dark`
  const visitor = await newVisitor(browser, baseURL)
  for (const [brand, address, ring] of [
    ['#fed294', job, 'rgb(34, 34, 34)'],
    ['#14213d', job, 'rgb(20, 33, 61)'],
    ['#14213d', widgetJob, 'rgb(242, 244, 246)'],
    ['#fed294', widgetJob, 'rgb(254, 210, 148)'],
  ] as const) {
    await queryDatabase(
      'open',
      'update organization set brand_color = $1 where slug = $2',
      [brand, 'ring-finders'],
    )
    await visitor.goto(address)
    for (const control of [
      visitor.getByLabel('Full name'),
      visitor.getByRole('button', { name: 'Send application' }),
    ]) {
      await expect(control).toBeEnabled()
      await control.focus()
      await expect(control).toHaveCSS('outline-style', 'solid')
      await expect(control).toHaveCSS('outline-color', ring)
    }
  }
})

test('a member shares the widget code from the dialog after publishing', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Shared Widget')
  await publishJob(page, 'Roofer')
  const member = await addTeammate(page, browser, 'Member')
  await createDraft(member, 'Tiler', 'Tiles')
  await member.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await member.getByRole('button', { name: 'Publish' }).click()
  await expect(shareDialog(member)).toContainText('all your open jobs')
  await shareDialog(member).getByRole('button', { name: 'Copy code' }).click()
  await expect(member.getByText('Copied the code')).toBeVisible()
  await expect(shareDialog(member)).toBeVisible()
  const snippet = await member.evaluate(() => navigator.clipboard.readText())

  // The same code as in the settings, which stay closed to members.
  await page.goto('/settings/careers')
  await expect(page.getByText(snippet, { exact: true })).toBeVisible()
  await member.goto('/settings/careers')
  await expect(member.getByRole('button', { name: 'Copy code' })).toHaveCount(0)

  using site = await website(snippet)
  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto(site.url)
  for (const name of [/Tiler/, /Roofer/]) {
    await expect(widget(visitor).getByRole('link', { name })).toBeVisible()
  }
})

test('Back to a website shows the jobs in its widget as they are now', async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithCompany(page, 'Owner', 'Old Windows')
  await publishJob(page, 'Window Fitter')
  const rename = (from: string, to: string) =>
    queryDatabase('open', 'update job set title = $2 where title = $1', [
      from,
      to,
    ])
  // Safari opens a frame that embed.js made from its history and its disk.
  // Chromium does so only with a frame that is in the page itself.
  using site = await website(
    `<iframe title="Open jobs" src="${baseURL}/embed/old-windows"></iframe>`,
  )
  using other = await website('Another website')
  const visitor = await newVisitor(browser)
  const leave = () => visitor.goto(other.url)
  const frame = widget(visitor)
  await visitor.goto(site.url, { waitUntil: 'networkidle' })
  await expect(frame.getByRole('link', { name: /Window Fitter/ })).toBeVisible()
  await leave()
  await rename('Window Fitter', 'Window Cleaner')
  await visitor.goBack({ waitUntil: 'networkidle' })
  const link = frame.getByRole('link', { name: /Window Cleaner/ })
  await expect(link).toBeVisible()

  const heading = (name: string) => frame.getByRole('heading', { name })
  await link.click()
  await expect(heading('Window Cleaner')).toBeVisible()
  // The first time back, the browser has no copy of the job's page yet.
  await leave()
  await visitor.goBack({ waitUntil: 'networkidle' })
  await expect(heading('Window Cleaner')).toBeVisible()
  await leave()
  await rename('Window Cleaner', 'Window Fitter')
  await visitor.goBack()
  await expect(heading('Window Fitter')).toBeVisible()
})

test('only the widget can be framed, and it never shows drafts', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Frame Shop')
  const address = await publishJob(page, 'Framer')
  const headers = async (path: string) =>
    (await page.request.get(path, { maxRedirects: 0 })).headers()

  for (const path of ['/embed/frame-shop', '/embed/frame-shop/framer']) {
    const found = await headers(path)
    expect(found['content-security-policy'], path).toMatch(
      /(^|; )frame-ancestors \*$/,
    )
    expect(found['x-frame-options'], path).toBeUndefined()
  }
  for (const path of [
    '/',
    '/dashboard/jobs',
    '/sign-in',
    '/jobs/frame-shop',
    address,
    '/api/health',
    '/nothing',
  ]) {
    const found = await headers(path)
    expect(found['content-security-policy'], path).toMatch(
      /(^|; )frame-ancestors 'none'$/,
    )
    expect(found['x-frame-options'], path).toBe('DENY')
  }

  const html = await (await page.request.get('/embed/frame-shop/framer')).text()
  expect(html).toContain('<meta name="robots" content="noindex"')
  expect(html).toContain(`<link rel="canonical" href="${address}"`)
  expect(html.match(/rel="canonical"/g)).toHaveLength(1)

  // Even the team sees only open jobs here: the session is not read.
  await createDraft(page, 'Secret', 'Draft')
  const id = page.url().split('/').at(-2)!
  expect((await page.goto(`/jobs/frame-shop/${id}`))?.status()).toBe(200)
  let asked = 0
  page.on('request', (request) => {
    if (request.url().includes('/_serverFn/')) asked++
  })
  for (const path of [`/embed/frame-shop/${id}`, '/embed/nobody']) {
    expect((await page.goto(path))?.status(), path).toBe(404)
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('link', { name: 'Go to Jobs' })).toHaveCount(0)
  }
  expect(asked).toBe(0)

  // A website that tries to frame a hosted page gets nothing.
  using site = await website(`<iframe src="${address}"></iframe>`)
  const visitor = await newVisitor(browser)
  await visitor.goto(site.url)
  await expect(visitor.frameLocator('iframe').getByText('Framer')).toHaveCount(
    0,
  )
})

test('the script and the job feed are public and cached', async ({
  page,
  request,
}) => {
  await signUpWithCompany(page, 'Owner', 'Feed Me')
  const address = await publishJob(page, 'Feeder')

  const embed = await request.get('/embed.js?v=1')
  expect(embed.headers()['content-type']).toContain('javascript')
  expect(embed.headers()['cache-control']).toBe('public, max-age=604800')
  expect((await embed.body()).byteLength).toBeLessThan(5 * 1024)

  const feed = await request.get('/api/public/feed-me/jobs.json')
  expect(feed.headers()['access-control-allow-origin']).toBe('*')
  expect(feed.headers()['cache-control']).toBe('public, max-age=300')
  expect(await feed.json()).toEqual({
    jobs: [
      {
        title: 'Feeder',
        department: '',
        location: '',
        workplaceType: 'onsite',
        employmentType: 'full_time',
        publishedAt: expect.stringMatching(/^\d{4}-/) as unknown,
        url: address,
      },
    ],
  })
  expect((await request.post('/api/public/feed-me/jobs.json')).status()).toBe(
    405,
  )
  expect((await request.get('/api/public/nobody/jobs.json')).status()).toBe(404)

  await closeJob(page)
  await expect(page.getByText('Job closed')).toBeVisible()
  expect(
    await (await request.get('/api/public/feed-me/jobs.json')).json(),
  ).toEqual({ jobs: [] })
})

test.describe('with the options for colours, groups and layout', () => {
  const brown = 'rgb(47, 23, 14)'
  const green = 'rgb(44, 113, 95)'
  const purple = 'rgb(128, 0, 128)'

  test('the widget groups its jobs, makes rows lower and takes the colours', async ({
    page,
    browser,
    baseURL,
  }) => {
    test.slow()
    await signUpWithCompany(page, 'Owner', 'Grouped Frames')
    for (const [title, department, location] of [
      ['Waiter', 'Service', 'Paris'],
      ['Cook', 'Kitchen', 'Berlin'],
    ] as const) {
      await createDraft(page, title, 'Text')
      await chooseDepartment(page, department)
      await chooseLocation(page, location)
      await page.getByRole('button', { name: 'Save changes' }).click()
      await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
      await publishDraft(page)
    }
    await publishJob(page, 'Porter')
    await queryDatabase(
      'open',
      `with company as (
         update organization set brand_color = '#2f170e',
           privacy_policy_url = 'https://example.com/privacy',
           linkedin_url = 'https://linkedin.com/company/acme'
         where slug = 'grouped-frames' returning id
       )
       update job set description = '<p><a href="https://example.com">Our menu</a></p>'
       where organization_id in (table company)`,
      [],
    )
    const visitor = await newVisitor(browser)
    const errors: Error[] = []
    visitor.on('pageerror', (error) => errors.push(error))
    const frame = widget(visitor)
    const headings = frame.getByRole('heading', { level: 2 })
    const row = (name: string) => frame.getByRole('link', { name })
    const heights = async () => {
      const found: number[] = []
      for (const name of ['Waiter', 'Cook', 'Porter'])
        found.push((await row(name).boundingBox())!.height)
      return found
    }
    const show = async (options: string) => {
      const site = await website(
        script(baseURL, `data-org="grouped-frames" ${options}`),
      )
      await visitor.goto(site.url)
      await expect(row('Porter')).toBeVisible()
      await expectToFit(frame)
      return site
    }

    using _plain = await show('')
    await expect(headings).toHaveCount(0)
    await expect(row('Cook')).toContainText('Kitchen, Berlin, on-site')
    // Those pages have it in their footer, a widget is part of a website.
    await expect(frame.getByText('LinkedIn')).toHaveCount(0)
    const standard = await heights()
    const text = await row('Cook')
      .getByText('Cook')
      .evaluate((element) => getComputedStyle(element).color)

    using _invalid = await show(
      'data-accent="red;x" data-link-color="2c715f" data-group-by="salary" data-layout="tiny"',
    )
    await expect(headings).toHaveCount(0)
    expect(await heights()).toEqual(standard)
    await expect(row('Cook').getByText('Cook')).toHaveCSS('color', text)
    await row('Cook').click()
    const send = frame.getByRole('button', { name: 'Send application' })
    await expect(send).toHaveCSS('background-color', brown)
    expect(errors).toEqual([])

    using _compact = await show(
      'data-group-by="department" data-layout="compact"',
    )
    // The order of the filter's menu.
    await expect(headings).toHaveText(['Service', 'Kitchen', 'Other'])
    const lists = frame.getByRole('list')
    await expect(lists).toHaveText([/^Waiter/, /^Cook/, /^Porter/])
    await expect(row('Cook')).toContainText('Berlin, on-site')
    await expect(row('Cook')).not.toContainText('Kitchen')
    for (const [index, height] of (await heights()).entries()) {
      expect(height).toBeGreaterThanOrEqual(44)
      expect(height).toBeLessThan(standard[index]! - 15)
    }

    using _colours = await show(
      'data-group-by="location" data-accent="#2C715F" data-link-color="#800080"',
    )
    await expect(headings).toHaveText(['Paris', 'Berlin', 'Other'])
    await expect(row('Cook')).not.toContainText('Berlin')
    await frame.getByLabel('Department').selectOption('Service')
    await expect(headings).toHaveText(['Paris'])
    await expect(frame.getByText('1 open job')).toBeVisible()
    await expectToFit(frame)
    await frame.getByLabel('Department').selectOption('')
    await expect(row('Cook').getByText('Cook')).toHaveCSS('color', purple)

    await row('Cook').click()
    await expect(send).toHaveCSS('background-color', green)
    await expect(send).toHaveCSS('color', 'rgb(255, 255, 255)')
    // With the keyboard, or there is no ring after a click.
    await frame.getByRole('checkbox', { name: /^Keep my details/ }).focus()
    await visitor.keyboard.press('Tab')
    await expect(send).toBeFocused()
    await expect(send).toHaveCSS('outline-color', green)
    const back = frame.getByRole('link', { name: 'Back to all jobs' })
    for (const link of [
      back,
      frame.getByRole('link', { name: 'Our menu' }),
      frame.getByRole('link', { name: 'privacy policy' }),
    ])
      await expect(link).toHaveCSS('color', purple)
    await expect(
      frame.getByRole('link', { name: 'Powered by HirePug' }),
    ).not.toHaveCSS('color', purple)
    await back.click()
    await expect(headings).toHaveText(['Paris', 'Berlin', 'Other'])
    await expect(row('Cook').getByText('Cook')).toHaveCSS('color', purple)

    // The careers page has the brand colour, whatever a website asks for.
    await visitor.goto(
      `${baseURL}/jobs/grouped-frames/cook?accent=%232C715F&link-color=%23800080`,
    )
    const own = visitor.getByRole('button', { name: 'Send application' })
    await expect(own).toHaveCSS('background-color', brown)
    await expect(visitor.getByRole('link', { name: 'Our menu' })).not.toHaveCSS(
      'color',
      purple,
    )
  })

  test('each option is in the code and the preview of the settings', async ({
    page,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Chosen Looks')
    await createDraft(page, 'Cook', 'Text')
    await chooseDepartment(page, 'Kitchen')
    await chooseLocation(page, 'Berlin')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
    await publishDraft(page)
    await publishJob(page, 'Porter')
    await page.goto('/settings/careers')

    const code = page.locator('code').filter({ hasText: 'data-org' })
    const preview = page.getByRole('region', { name: 'Jobs in the preview' })
    const headings = preview.getByRole('heading')
    const choose = (group: string, name: string) =>
      page
        .getByRole('group', { name: group })
        .getByRole('button', { name })
        .click()
    const before = (await code.textContent())!
    await expect(headings).toHaveCount(0)
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])

    await choose('Group jobs', 'Department')
    await expect(code).toContainText('data-group-by="department"')
    await expect(headings).toHaveText(['Kitchen', 'Other'])
    await expect(preview.getByText('Berlin, on-site, full-time')).toBeVisible()
    await page.getByRole('button', { name: 'Copy code' }).click()
    await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
    await choose('Group jobs', 'Location')
    await expect(page.getByRole('button', { name: 'Copy code' })).toBeVisible()
    await expect(code).toContainText('data-group-by="location"')
    await expect(headings).toHaveText(['Berlin', 'Other'])
    await choose('Group jobs', 'None')
    await expect(headings).toHaveCount(0)
    await expect(code).toHaveText(before)

    const height = () =>
      preview.evaluate(
        (region) => region.firstElementChild!.getBoundingClientRect().height,
      )
    const standard = await height()
    await choose('Layout', 'Compact')
    await expect(code).toContainText('data-layout="compact"')
    expect(await height()).toBeLessThan(standard - 15)
    await choose('Layout', 'Standard')
    await expect(code).toHaveText(before)

    const link = page.getByLabel('Link colour', { exact: true })
    await link.fill('800080')
    await expect(code).toContainText('data-link-color="#800080"')
    await expect(preview.getByText('Cook')).toHaveCSS('color', purple)
    await link.fill('')
    await expect(code).toHaveText(before)

    const accent = page.getByLabel('Accent colour', { exact: true })
    const sample = page.getByText('Send application')
    const wrong = page.getByText('Enter a colour code, such as #2C715F.')
    await expect(sample).toHaveCount(0)
    await page.getByLabel('Pick an accent colour').fill('#2c715f')
    await expect(accent).toHaveValue('#2c715f')
    await expect(code).toContainText('data-accent="#2C715F"')
    await expect(sample).toHaveCSS('background-color', green)
    await accent.fill('#2C71')
    await expect(wrong).toBeVisible()
    await expect(sample).toHaveCount(0)
    await expect(code).toHaveText(before)
    await accent.fill('')
    await expect(wrong).toHaveCount(0)
    await expect(code).toHaveText(before)
  })

  test('nothing is too wide for a phone', async ({
    page,
    browser,
    baseURL,
  }) => {
    await signUpWithCompany(page, 'Owner', 'Narrow Groups')
    await createDraft(page, 'Speller', 'Text')
    await chooseDepartment(page, 'Letters')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('button', { name: 'Publish' })).toBeEnabled()
    await publishDraft(page)
    const title = 'Rindfleischetikettierung'.repeat(5)
    expect(title).toHaveLength(120)
    const department = 'Donaudampfschifffahrtsgesellschaftsamt'
    expect(department).toHaveLength(38)
    await queryDatabase(
      'open',
      `with company as (
         update organization set linkedin_url = $1, x_url = $1,
           instagram_url = $1, facebook_url = $1
         where slug = 'narrow-groups' returning id
       ), renamed as (
         update department set name = $2 where organization_id in (table company)
       )
       update job set title = $3 where organization_id in (table company)`,
      ['https://example.com/acme', department, title],
    )
    const [list, job] = ['/jobs/narrow-groups', '/jobs/narrow-groups/speller']
    const grouped = `${list.replace('/jobs/', '/embed/')}?group-by=department`
    const visitor = await newVisitor(browser, baseURL)
    await page.setViewportSize({ width: 375, height: 800 })
    await visitor.setViewportSize({ width: 375, height: 800 })
    const width = (on: typeof page) =>
      on.evaluate(() => document.documentElement.scrollWidth)
    for (const path of [grouped, `${grouped}&layout=compact`, list, job]) {
      await visitor.goto(path)
      const text = visitor.getByText(title).first()
      await expect(text).toBeVisible()
      const box = (await text.boundingBox())!
      expect(box.x + box.width, path).toBeLessThanOrEqual(375)
      expect(await width(visitor), path).toBe(375)
    }

    await page.goto('/settings/careers')
    const group = page.getByRole('group', { name: 'Group jobs' })
    await group.getByRole('button', { name: 'Department' }).click()
    const preview = page.getByRole('region', { name: 'Jobs in the preview' })
    await expect(preview.getByRole('heading')).toHaveText([department])
    for (const layout of ['Compact', 'Standard']) {
      await page
        .getByRole('group', { name: 'Layout' })
        .getByRole('button', { name: layout })
        .click()
      expect(await width(page)).toBe(375)
      expect(
        await preview.evaluate((box) => box.scrollWidth - box.clientWidth),
      ).toBe(0)
    }
  })
})
