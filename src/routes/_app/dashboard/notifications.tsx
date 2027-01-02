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

const columns = { 'in-app': 'In app', email: 'Email' }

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
      <Table
        aria-label="Notification settings"
        className="max-sm:block"
        // The roles are written out because some browsers drop them when the
        // parts are not laid out as a table, as on a phone.
        role="table"
      >
        <TableHeader role="rowgroup" className="max-sm:sr-only">
          <TableRow role="row">
            <TableHead role="columnheader" scope="col">
              <span className="sr-only">Type</span>
            </TableHead>
            <TableHead role="columnheader" scope="col" id="in-app">
              {columns['in-app']}
            </TableHead>
            <TableHead
              role="columnheader"
              scope="col"
              id="email"
              className="pr-0"
            >
              {columns.email}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody role="rowgroup" className="max-sm:block">
          <Type
            id="applications"
            name="New applications"
            description="For the jobs whose hiring team you are on, if you can see their candidates."
            inApp={
              <Toggle
                type="applications"
                column="in-app"
                checked={settings.applicationsInApp}
                onChange={(applicationsInApp) => save({ applicationsInApp })}
              />
            }
            email={
              <div className="flex items-center gap-2">
                <ColumnName column="email" />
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
                    className="w-36"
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
              </div>
            }
          />
          <Type
            id="answers"
            name="Answers from candidates"
            description="For the jobs you lead, and the candidates you wrote to."
            inApp={
              <Toggle
                type="answers"
                column="in-app"
                checked={settings.answersInApp}
                onChange={(answersInApp) => save({ answersInApp })}
              />
            }
            email={
              <Toggle
                type="answers"
                column="email"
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
                type="mentions"
                column="in-app"
                checked={settings.mentionsInApp}
                onChange={(mentionsInApp) => save({ mentionsInApp })}
              />
            }
            email={
              <Toggle
                type="mentions"
                column="email"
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
                type="rsvps"
                column="in-app"
                checked={settings.rsvpsInApp}
                onChange={(rsvpsInApp) => save({ rsvpsInApp })}
              />
            }
            email={
              <Toggle
                type="rsvps"
                column="email"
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
    <TableRow
      role="row"
      className="hover:bg-transparent max-sm:flex max-sm:flex-wrap max-sm:gap-x-6 max-sm:gap-y-2 max-sm:pt-4 max-sm:pb-2"
    >
      <th
        role="rowheader"
        scope="row"
        className="py-4 pr-3 text-left font-normal max-sm:basis-full max-sm:p-0"
      >
        <span id={id} className="block text-[17px] font-semibold">
          {name}
        </span>
        <span className="block text-[15px] leading-[1.45] text-pretty text-muted-foreground sm:max-w-[45ch]">
          {description}
        </span>
      </th>
      <TableCell role="cell" className="max-sm:p-0">
        {inApp}
      </TableCell>
      <TableCell role="cell" className="pr-0 max-sm:p-0">
        {email}
      </TableCell>
    </TableRow>
  )
}

/** Beside each control on a phone, where the headings are out of sight. It is
 * already in the name of the control. */
const ColumnName = ({ column }: { column: keyof typeof columns }) => (
  <span aria-hidden className="text-[15px] sm:hidden">
    {columns[column]}
  </span>
)

function Toggle({
  type,
  column,
  checked,
  onChange,
}: {
  /** The id of its row. */
  type: string
  /** The id of its column. */
  column: keyof typeof columns
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  const hydrated = useHydrated()
  return (
    // As large as a finger needs. The outline is around all of it.
    <label className="-ml-2 flex h-11 w-12 cursor-pointer items-center justify-center rounded-full max-sm:-ml-1.5 max-sm:w-auto max-sm:gap-2 max-sm:px-1.5 has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ring">
      <ColumnName column={column} />
      <Switch
        aria-labelledby={`${type} ${column}`}
        checked={checked}
        onCheckedChange={onChange}
        disabled={!hydrated}
        className="focus-visible:border-transparent focus-visible:ring-0"
      />
    </label>
  )
}
