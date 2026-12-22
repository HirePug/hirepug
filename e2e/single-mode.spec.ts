import {
  expect,
  fillSignUp,
  invite,
  newVisitor,
  signUpWithCompany,
  test,
  uniqueEmail,
} from './fixtures.ts'

const baseURL = 'http://localhost:3101'
test.use({ baseURL })

test('only the first company can be created, others join by invitation', async ({
  page,
  browser,
}) => {
  await signUpWithCompany(page, 'Owner', 'Only Company')

  const visitor = await newVisitor(browser, baseURL)
  await visitor.goto('/sign-in')
  await expect(
    visitor.getByRole('link', { name: 'Create an account' }),
  ).toHaveCount(0)
  await visitor.goto('/sign-up')
  await expect(
    visitor.getByText('This instance is invite-only').first(),
  ).toBeVisible()
  const direct = await visitor.request.post('/api/auth/sign-up/email', {
    headers: { Origin: baseURL },
    data: { name: 'Eve', email: uniqueEmail('eve'), password: 'long enough' },
  })
  expect(direct.status()).toBe(403)

  const link = await invite(page, uniqueEmail('invited'))
  await visitor.goto(link)
  await visitor.getByRole('link', { name: 'Create an account' }).click()
  await fillSignUp(visitor, 'Invited Person')
  await visitor.getByRole('button', { name: 'Accept invitation' }).click()
  await expect(visitor.getByText('Only Company')).toBeVisible()
})
