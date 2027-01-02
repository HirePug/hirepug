import { expect, signUpWithCompany, test } from './fixtures.ts'

test('an address can be closed while something is being saved', async ({
  page,
}) => {
  test.slow()
  await signUpWithCompany(page, 'Olga Owner', 'Patient Places')
  await page.goto('/settings/locations')
  const note = page.getByRole('main').getByRole('status').last()
  const street = page.getByLabel('Street and number')
  const search = page.getByLabel('Search locations')
  const press = (name: string) =>
    page.getByRole('button', { name, exact: true }).click()
  let asked = 0
  page.on('dialog', (dialog) => {
    asked++
    return dialog.accept()
  })
  for (const name of ['Berlin', 'Rome']) {
    // Works once React is ready.
    await expect(async () => {
      await press('Add location')
      await expect(page.getByLabel('Name of the new location')).toBeVisible({
        timeout: 1000,
      })
    }).toPass()
    await page.getByLabel('Name of the new location').fill(name)
    await page.keyboard.press('Enter')
    await expect(note).toContainText(`${name} added.`)
  }

  for (const own of [true, false]) {
    for (const close of ['Cancel', 'Escape']) {
      for (const fails of [true, false]) {
        const what = `${own} ${close} ${fails}`
        asked = 0
        await press('Edit address of Berlin')
        await street.fill(what)
        const { promise, resolve } = Promise.withResolvers<void>()
        await page.route('**/_serverFn/**', async (route) => {
          if (route.request().method() !== 'POST') return route.continue()
          await promise
          await (fails ? route.abort() : route.continue())
        })
        await press(own ? 'Save address' : 'Archive Rome')
        await expect(
          page.getByRole('button', { name: 'Save address' }),
        ).toBeDisabled()
        if (close === 'Cancel') await press('Cancel')
        else await street.press('Escape')
        // About what is typed, unless that is what is being saved.
        expect(asked).toBe(!own && close === 'Escape' ? 1 : 0)
        await expect(street).toHaveCount(0)
        await search.fill('e')
        resolve()
        await expect(note).toHaveText(
          fails ? /./ : own ? 'Address of Berlin saved.' : /^Rome archived\./,
        )
        await page.waitForTimeout(300)
        await expect(street).toHaveCount(0)
        await expect(search).toHaveValue('e')
        await expect(search).toBeFocused()
        await page.unroute('**/_serverFn/**')
        if (own && !fails) {
          await expect(page.getByText(what)).toBeVisible()
        }
        if (!own && !fails) {
          await press('Undo')
          await expect(
            page.getByRole('button', { name: 'Archive Rome' }),
          ).toBeEnabled()
        }
      }
    }
  }
})
