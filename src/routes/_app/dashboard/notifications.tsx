import {
  useMutation,
  useMutationState,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query'
import type { Mutation } from '@tanstack/react-query'
import { createFileRoute, useHydrated } from '@tanstack/react-router'
import { useReducer } from 'react'
import type { ReactNode } from 'react'
import { useAction } from '#/components/actions.tsx'
import { PageHeader } from '#/components/page.tsx'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select.tsx'
import { Switch } from '#/components/ui/switch.tsx'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table.tsx'
import {
  notificationSettings,
  notificationSettingsSchema,
} from '#/lib/email-templates.ts'
import type { NotificationSettings } from '#/lib/email-templates.ts'
import {
  notificationSettingsQuery,
  saveNotificationSettings,
} from '#/lib/functions/emails.ts'
import { keysOf } from '#/lib/jobs.ts'

export const Route = createFileRoute('/_app/dashboard/notifications')({
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(notificationSettingsQuery),
  head: () => ({ meta: [{ title: 'Notification settings · HirePug' }] }),
  component: Notifications,
})

const { queryKey } = notificationSettingsQuery
const emailChoice = notificationSettingsSchema.shape.applicationEmails

type Change = Partial<NotificationSettings>

/** The settings as they are chosen, also while they are being saved. */
function useSettings() {
  const queryClient = useQueryClient()
  const { data: stored } = useSuspenseQuery(notificationSettingsQuery)
  // Also those from before they left the page and came back. The layout finds
  // them by this key too, and asks before they are lost.
  const mutationKey = queryKey
  const saving = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: ({ state }: Mutation<unknown, Error, Change>) => state.variables,
  })
  const [, showNow] = useReducer((times: number) => times + 1, 0)
  const run = useAction(queryKey)
  const { mutateAsync } = useMutation({
    mutationKey,
    // One after the other, so the last choice is also the last one saved.
    scope: { id: 'notification-settings' },
    // Fails without a connection, instead of waiting for one.
    networkMode: 'always',
    mutationFn: (change: Change) => saveNotificationSettings({ data: change }),
    onSuccess: async (_, change) => {
      // An older answer that is still on its way must not replace it.
      await queryClient.cancelQueries(notificationSettingsQuery)
      // Or the old choice would show until the settings are loaded again.
      queryClient.setQueryData(queryKey, (all) => all && { ...all, ...change })
    },
  })
  return {
    settings: saving.reduce<NotificationSettings>(
      (all, change) => ({ ...all, ...change }),
      stored,
    ),
    save: (change: Change) => {
      void run(() => mutateAsync(change), 'Changes saved')
      // The library tells the page a moment later, and a second press before
      // that would choose the same again.
      showNow()
    },
  }
}

function Notifications() {
  const { settings, save } = useSettings()
  const hydrated = useHydrated()
  return (
    <>
      <PageHeader
        title="Notification settings"
        description="These settings are only for you, and only for this organization. Invitations and changes to interviews you take part in always come by email, at once."
      />
      <Table aria-label="Notification settings">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">
              <span className="sr-only">Type</span>
            </TableHead>
            <TableHead scope="col" id="in-app">
              In app
            </TableHead>
            <TableHead scope="col" id="email" className="pr-0">
              Email
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <Type
            id="applications"
            name="New applications"
            description="For the jobs whose hiring team you are on, if you can see their candidates."
            inApp={
              <Toggle
                labelledBy="applications in-app"
                checked={settings.applicationsInApp}
                onChange={(applicationsInApp) => save({ applicationsInApp })}
              />
            }
            email={
              <Select
                value={settings.applicationEmails}
                onValueChange={(value) =>
                  save({ applicationEmails: emailChoice.parse(value) })
                }
                disabled={!hydrated}
              >
                <SelectTrigger
                  size="sm"
                  aria-labelledby="applications email"
                  // Or it does not fit beside the rest on a phone.
                  className="w-36 max-sm:w-32 max-sm:gap-1 max-sm:px-2.5"
                  savesAtOnce
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {keysOf(notificationSettings).map((setting) => (
                    <SelectItem key={setting} value={setting}>
                      {notificationSettings[setting]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          <Type
            id="answers"
            name="Answers from candidates"
            description="For the jobs you lead, and the candidates you wrote to."
            inApp={
              <Toggle
                labelledBy="answers in-app"
                checked={settings.answersInApp}
                onChange={(answersInApp) => save({ answersInApp })}
              />
            }
            email={
              <Toggle
                labelledBy="answers email"
                checked={settings.answerEmails}
                onChange={(answerEmails) => save({ answerEmails })}
              />
            }
          />
          <Type
            id="mentions"
            name="Mentions"
            description="When a teammate mentions you in a note, by name or in a group."
            inApp={
              <Toggle
                labelledBy="mentions in-app"
                checked={settings.mentionsInApp}
                onChange={(mentionsInApp) => save({ mentionsInApp })}
              />
            }
            email={
              <Toggle
                labelledBy="mentions email"
                checked={settings.mentionEmails}
                onChange={(mentionEmails) => save({ mentionEmails })}
              />
            }
          />
          <Type
            id="rsvps"
            name="Accepted or declined interviews"
            description="When a candidate answers the invitation to an interview you added."
            inApp={
              <Toggle
                labelledBy="rsvps in-app"
                checked={settings.rsvpsInApp}
                onChange={(rsvpsInApp) => save({ rsvpsInApp })}
              />
            }
            email={
              <Toggle
                labelledBy="rsvps email"
                checked={settings.rsvpEmails}
                onChange={(rsvpEmails) => save({ rsvpEmails })}
              />
            }
          />
        </TableBody>
      </Table>
    </>
  )
}

function Type({
  id,
  name,
  description,
  inApp,
  email,
}: {
  id: string
  name: string
  description: string
  inApp: ReactNode
  email: ReactNode
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <th scope="row" className="py-4 pr-3 text-left font-normal">
        <span id={id} className="block text-[17px] font-semibold">
          {name}
        </span>
        <span className="block max-w-[45ch] text-[15px] leading-[1.45] text-pretty text-muted-foreground">
          {description}
        </span>
      </th>
      <TableCell>{inApp}</TableCell>
      <TableCell className="pr-0">{email}</TableCell>
    </TableRow>
  )
}

function Toggle({
  labelledBy,
  checked,
  onChange,
}: {
  /** The ids of its row and its column. */
  labelledBy: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  const hydrated = useHydrated()
  return (
    // As large as a finger needs. The outline is around all of it.
    <label className="-ml-2 flex h-11 w-12 cursor-pointer items-center justify-center rounded-full has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ring">
      <Switch
        aria-labelledby={labelledBy}
        checked={checked}
        onCheckedChange={onChange}
        disabled={!hydrated}
        className="focus-visible:border-transparent focus-visible:ring-0"
      />
    </label>
  )
}
