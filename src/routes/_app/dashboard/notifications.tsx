import { useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useAction } from '#/components/actions.tsx'
import { PageTitle, Section } from '#/components/page.tsx'
import { notificationSettings } from '#/lib/email-templates.ts'
import {
  notificationSettingQuery,
  saveNotificationSetting,
} from '#/lib/functions/emails.ts'
import { keysOf } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/notifications')({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(notificationSettingQuery),
  head: () => ({ meta: [{ title: 'Email notifications · HirePug' }] }),
  component: Notifications,
})

function Notifications() {
  const { data: current } = useSuspenseQuery(notificationSettingQuery)
  const run = useAction(notificationSettingQuery.queryKey)
  return (
    <>
      <PageTitle>Email notifications</PageTitle>
      <div>
        <Section
          title="New applications"
          description="You get these for the jobs whose hiring team you are on, if you can see their candidates. This setting is only for you, and only for this organization. Emails about notes that mention you and about your interviews always come at once."
        >
          <fieldset className="border-t-[1.5px] border-foreground">
            <legend className="sr-only">New applications</legend>
            {keysOf(notificationSettings).map((setting) => (
              <label
                key={setting}
                className="flex cursor-pointer items-center gap-3.5 border-b py-4 text-[17px] font-semibold"
              >
                <input
                  type="radio"
                  name="setting"
                  className="size-[22px] flex-none accent-primary"
                  checked={setting === current}
                  onChange={() =>
                    run(
                      () => saveNotificationSetting({ data: { setting } }),
                      'Changes saved',
                    )
                  }
                />
                {notificationSettings[setting]}
              </label>
            ))}
          </fieldset>
        </Section>
      </div>
    </>
  )
}
