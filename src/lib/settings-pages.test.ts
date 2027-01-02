import { expect, it } from 'vitest'
import { findSettings } from './settings-pages.ts'

const found = (
  role: 'owner' | 'admin' | 'member',
  text: string,
  billing = false,
) =>
  findSettings(
    {
      user: { id: 'u', name: 'Someone', email: 'someone@example.com' },
      organizations: [],
      organization: {
        id: 'o',
        name: 'Company',
        logoUrl: null,
        canManage: role !== 'member',
        isOwner: role === 'owner',
        twoFactorDue: null,
      },
      billing: billing ? { trialDaysLeft: null, readOnly: false } : null,
    },
    text,
  ).map(({ label }) => label)

it('finds the settings pages that someone has in their menus', () => {
  expect(found('owner', 'TEAM')).toEqual(['Team'])
  expect(found('admin', 'team')).toEqual(['Team'])
  expect(found('member', 'team')).toEqual([])
  expect(found('owner', 'email')).toEqual([
    'Email templates',
    'Notification settings',
  ])
  expect(found('member', 'email')).toEqual(['Notification settings'])
  for (const text of ['notifications', 'Notification settings'])
    expect(found('member', text)).toEqual(['Notification settings'])
  expect(found('member', 'a')).toEqual(['Notification settings'])
})

it.each(['owner', 'admin', 'member'] as const)(
  'finds My profile as %s',
  (role) => {
    expect(found(role, 'my profile')).toEqual(['My profile'])
  },
)

it('finds Webhooks for owners and admins', () => {
  expect(found('owner', 'webhook')).toEqual(['Webhooks'])
  expect(found('admin', 'webhook')).toEqual(['Webhooks'])
  expect(found('member', 'webhook')).toEqual([])
})

it('finds Billing and the audit log only for who has them', () => {
  expect(found('owner', 'billing', true)).toEqual(['Billing'])
  expect(found('owner', 'billing')).toEqual([])
  expect(found('admin', 'billing', true)).toEqual([])
  expect(found('owner', 'audit')).toEqual(['Audit log'])
  expect(found('admin', 'audit')).toEqual([])
})
