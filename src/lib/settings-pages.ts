import { linkOptions } from '@tanstack/react-router'
import type { getViewer } from '#/lib/functions/session.ts'

type Viewer = Awaited<ReturnType<typeof getViewer>>

const allGroups = [
  {
    heading: 'Company',
    pages: linkOptions([
      { to: '/settings/organization', label: 'Organization' },
      { to: '/settings/team', label: 'Team' },
      { to: '/settings/careers', label: 'Careers page' },
      { to: '/settings/departments', label: 'Departments' },
      { to: '/settings/locations', label: 'Locations' },
      { to: '/settings/billing', label: 'Billing' },
    ]),
  },
  {
    heading: 'Hiring',
    pages: linkOptions([
      { to: '/settings/stages', label: 'Default stages' },
      { to: '/settings/scorecards', label: 'Scorecards' },
      { to: '/settings/event-templates', label: 'Event templates' },
      { to: '/settings/templates', label: 'Email templates' },
      { to: '/settings/rejection-reasons', label: 'Rejection reasons' },
      { to: '/settings/sources', label: 'Sources' },
      { to: '/settings/tags', label: 'Tags' },
    ]),
  },
  {
    heading: 'Data',
    pages: linkOptions([
      { to: '/settings/privacy', label: 'Privacy' },
      { to: '/settings/webhooks', label: 'Webhooks' },
      { to: '/settings/audit', label: 'Audit log' },
    ]),
  },
]

/** What everyone can set for themselves, in the account menu. */
const ownPages = linkOptions([
  { to: '/dashboard/profile', label: 'My profile' },
  {
    to: '/dashboard/notifications',
    label: 'Notification settings',
    /** Another text that finds it. */
    alias: 'Email notifications',
  },
])

/** The pages in the Settings menu. */
export function settingsGroups(viewer: Viewer) {
  const isOwner = viewer?.organization?.isOwner
  return allGroups.map(({ heading, pages }) => ({
    heading,
    pages: pages.filter(
      ({ to }) =>
        (to !== '/settings/audit' || isOwner) &&
        (to !== '/settings/billing' || (isOwner && viewer.billing)),
    ),
  }))
}

/** The pages with a text in their name that the viewer can open. */
export function findSettings(viewer: Viewer, text: string) {
  const has = (name: string) => name.toLowerCase().includes(text.toLowerCase())
  return [
    ...(viewer?.organization?.canManage
      ? settingsGroups(viewer).flatMap(({ pages }) => pages)
      : []),
    ...ownPages,
  ].filter((page) => has(page.label) || ('alias' in page && has(page.alias)))
}
