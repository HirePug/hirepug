import { useSuspenseQuery } from '@tanstack/react-query'
import { Link, Outlet, createFileRoute } from '@tanstack/react-router'
import { PageTitle, Tabs, tabLink } from '#/components/page.tsx'
import { viewerQuery } from '#/lib/functions/session.ts'

export const Route = createFileRoute('/_app/settings')({
  component: SettingsLayout,
})

function SettingsLayout() {
  const { data: viewer } = useSuspenseQuery(viewerQuery)
  return (
    <>
      <PageTitle>Settings</PageTitle>
      {/* On a phone they scroll sideways. Without a finger that is hard. */}
      <Tabs label="Settings sections" className="gap-y-0! sm:flex-wrap">
        <Link to="/settings/organization" {...tabLink}>
          Organization
        </Link>
        <Link to="/settings/careers" {...tabLink}>
          Careers page
        </Link>
        <Link to="/settings/team" {...tabLink}>
          Team
        </Link>
        <Link to="/settings/stages" {...tabLink}>
          Default stages
        </Link>
        <Link to="/settings/templates" {...tabLink}>
          Email templates
        </Link>
        <Link to="/settings/departments" {...tabLink}>
          Departments
        </Link>
        <Link to="/settings/locations" {...tabLink}>
          Locations
        </Link>
        <Link to="/settings/rejection-reasons" {...tabLink}>
          Rejection reasons
        </Link>
        <Link to="/settings/sources" {...tabLink}>
          Sources
        </Link>
        <Link to="/settings/privacy" {...tabLink}>
          Privacy
        </Link>
        {viewer?.organization?.isOwner && (
          <Link to="/settings/audit" {...tabLink}>
            Audit log
          </Link>
        )}
        {viewer?.organization?.isOwner && viewer.billing && (
          <Link to="/settings/billing" {...tabLink}>
            Billing
          </Link>
        )}
      </Tabs>
      <div>
        <Outlet />
      </div>
    </>
  )
}
