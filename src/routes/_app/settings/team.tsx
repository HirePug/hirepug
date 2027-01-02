import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { cn } from 'cn'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import {
  ConfirmButton,
  CopyButton,
  sayNotSaved,
  useAction,
} from '#/components/actions.tsx'
import {
  useFormSave,
  useUnsavedQuestion,
} from '#/components/candidate-stepper.tsx'
import {
  Field,
  FormError,
  SubmitButton,
  unwrap,
  useForm,
} from '#/components/form.tsx'
import { Section } from '#/components/page.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Label } from '#/components/ui/label.tsx'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select.tsx'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table.tsx'
import { authClient } from '#/lib/auth-client.ts'
import { isHiddenInvitation, teamQuery } from '#/lib/functions/organization.ts'
import type { getTeam } from '#/lib/functions/organization.ts'
import { jobRoles } from '#/lib/jobs.ts'
import { inviteSchema, roles } from '#/lib/schemas.ts'
import type { Role } from '#/lib/schemas.ts'

export const Route = createFileRoute('/_app/settings/team')({
  loader: ({ context }) => context.queryClient.ensureQueryData(teamQuery),
  head: () => ({ meta: [{ title: 'Team · HirePug' }] }),
  component: TeamSettings,
})

const roleLabels: Record<string, string> = {
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member',
}
const labelFor = (role: string | null) => roleLabels[role ?? ''] ?? role

type EmailField = { emailField: RefObject<HTMLInputElement | null> }

const alreadyInvited =
  'This person already has an invitation. Resend it below, or revoke it first.'

/** Whether the list has a working invitation for an address, in small letters
 * as Better Auth saves it. */
const hasInvitation = (
  team: Awaited<ReturnType<typeof getTeam>> | undefined,
  email: string,
) => team?.invitations.some((row) => row.email === email && !row.expired)

function TeamSettings() {
  const { data: team } = useSuspenseQuery(teamQuery)
  const emailField = useRef<HTMLInputElement>(null)
  /** The address that already had an invitation. */
  const [refused, setRefused] = useState<string>()
  // Cleared while rendering, so that the error leaves the screen together with
  // the row.
  if (refused && !hasInvitation(team, refused)) setRefused(undefined)
  return (
    <>
      <InviteSection
        emailField={emailField}
        isRefused={Boolean(refused)}
        onRefused={setRefused}
      />
      <MembersSection />
      <InvitationsSection
        emailField={emailField}
        onSettled={(email) =>
          setRefused((last) => (last === email ? undefined : last))
        }
      />
    </>
  )
}

function RoleSelect({
  allowOwner,
  ...props
}: {
  allowOwner: boolean
  id?: string
  name?: string
  value?: string
  defaultValue?: string
  'aria-label'?: string
  onValueChange?: (role: Role) => void
}) {
  const { id, 'aria-label': ariaLabel, onValueChange, ...select } = props
  return (
    <Select
      {...select}
      onValueChange={(value) => onValueChange?.(value as Role)}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        className="w-32"
        savesAtOnce={Boolean(onValueChange)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {roles
          .filter((role) => allowOwner || role !== 'owner')
          .map((role) => (
            <SelectItem key={role} value={role}>
              {roleLabels[role]}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  )
}

function InviteSection({
  emailField,
  isRefused,
  onRefused,
}: EmailField & {
  /** Whether "already has an invitation" is still true. */
  isRefused: boolean
  onRefused: (email: string) => void
}) {
  const { data: team } = useSuspenseQuery(teamQuery)
  const queryClient = useQueryClient()
  const askDuring = useFormSave()
  useUnsavedQuestion()
  const { form, errors, formError, pending } = useForm(
    inviteSchema,
    async ({ email, role }) => {
      // Or "Invitation created" of the last one stands above an error.
      toast.dismiss()
      try {
        await askDuring(() =>
          unwrap(
            authClient.organization.inviteMember({
              organizationId: team.orgId,
              email,
              role,
            }),
            {
              USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: async () => {
                if (await isHiddenInvitation(queryClient, email)) {
                  return 'This person already has an invitation, which only owners see. Ask an owner to revoke it first.'
                }
                const list = queryClient.getQueryData(teamQuery.queryKey)
                // A colleague was faster, or the list could not be loaded.
                if (!hasInvitation(list, email.toLowerCase())) {
                  return 'The invitations have just changed. Try again.'
                }
                onRefused(email.toLowerCase())
                return alreadyInvited
              },
            },
          ),
        )
        await queryClient.invalidateQueries({ queryKey: teamQuery.queryKey })
        toast.success(
          team.emailIsSetUp
            ? `Invitation sent to ${email}`
            : 'Invitation created. Copy the link below and share it yourself.',
        )
        // Or it is the next address, typed meanwhile.
        if (emailField.current?.value === email) {
          emailField.current.form?.reset()
        }
      } finally {
        // The button loses the focus while it is disabled. Someone who went
        // elsewhere meanwhile keeps their place.
        if (document.activeElement?.matches('body, :disabled')) {
          emailField.current?.focus()
        }
      }
    },
    (message) => sayNotSaved('The invitation was not sent.', message),
  )

  return (
    <Section
      title="Invite a teammate"
      description="Members see the jobs they are on, and their role on each job decides what they can do. Admins can do everything on every job, and also manage the team and settings."
    >
      <form
        {...form}
        data-saving={pending ? '' : undefined}
        className="flex flex-wrap items-start gap-3"
      >
        <div className="min-w-60 flex-1">
          <Field
            ref={emailField}
            label="Email"
            name="email"
            type="email"
            autoComplete="off"
            error={errors.email}
          />
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid gap-2">
            <Label htmlFor="role">Role</Label>
            <RoleSelect
              id="role"
              name="role"
              defaultValue="member"
              allowOwner={team.viewerRole === 'owner'}
            />
          </div>
          <SubmitButton pending={pending}>Send invitation</SubmitButton>
        </div>
      </form>
      <FormError>
        {formError === alreadyInvited && !isRefused ? undefined : formError}
      </FormError>
    </Section>
  )
}

function MembersSection() {
  const { data: team } = useSuspenseQuery(teamQuery)
  const run = useAction(teamQuery.queryKey)
  const viewerIsOwner = team.viewerRole === 'owner'

  return (
    <Section title="Members">
      {/* As around the pending invitations. */}
      <div className="outline-offset-2 outline-ring has-[table:focus-visible]:outline-3">
        <Table aria-label="Members" tabIndex={-1} className="outline-none">
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {team.members.map((member) => {
              const isViewer = member.userId === team.viewerId
              const editable =
                !isViewer && (viewerIsOwner || member.role !== 'owner')
              return (
                <TableRow key={member.id}>
                  <TableCell className="min-w-48 wrap-anywhere whitespace-normal">
                    <div className="font-semibold">
                      {member.name}
                      {isViewer && ' (you)'}
                    </div>
                    <div className="text-muted-foreground">{member.email}</div>
                  </TableCell>
                  <TableCell>
                    {editable ? (
                      <RoleSelect
                        aria-label={`Role of ${member.name}`}
                        value={member.role}
                        allowOwner={viewerIsOwner}
                        onValueChange={(role) =>
                          run(
                            () =>
                              unwrap(
                                authClient.organization.updateMemberRole({
                                  organizationId: team.orgId,
                                  memberId: member.id,
                                  role,
                                }),
                              ),
                            `${member.name} is now ${labelFor(role)}${role === 'member' ? '. They now see only the jobs they are on.' : ''}`,
                          )
                        }
                      />
                    ) : (
                      labelFor(member.role)
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {editable && (
                      <ConfirmButton
                        label="Remove"
                        ariaLabel={`Remove ${member.name}`}
                        title={`Remove ${member.name}?`}
                        description="They lose access right away. Their notes and activity stay. An owner becomes the lead of the jobs they lead."
                        onConfirm={() =>
                          run(
                            () =>
                              unwrap(
                                authClient.organization.removeMember({
                                  organizationId: team.orgId,
                                  memberIdOrEmail: member.id,
                                }),
                              ),
                            `${member.name} was removed`,
                          )
                        }
                      />
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </Section>
  )
}

function InvitationsSection({
  emailField,
  onSettled,
}: EmailField & {
  /** The working invitation for an address was resent or revoked. */
  onSettled: (email: string) => void
}) {
  const { data: team } = useSuspenseQuery(teamQuery)
  const queryClient = useQueryClient()
  const run = useAction(teamQuery.queryKey)
  const [resending, setResending] = useState(false)
  /** The invitation that replaced an expired one. Its new row takes the focus. */
  const renewed = useRef<string>(undefined)
  /** The last "Resend" that was pressed. */
  const pressed = useRef<HTMLButtonElement>(undefined)
  const rows = useRef<HTMLTableSectionElement>(null)
  useLayoutEffect(() => {
    if (!pressed.current || pressed.current.isConnected) return
    pressed.current = undefined
    // It went away with its row, and nothing else has the focus.
    if (document.activeElement !== document.body) return
    const table = rows.current?.closest('table')
    if (table) table.focus({ preventScroll: true })
    else emailField.current?.focus({ preventScroll: true })
  }, [team.invitations, emailField])
  /** Another row can be under the pointer now, so the next click is ignored. */
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (!paused || resending) return
    const timer = setTimeout(() => setPaused(false), 1000)
    return () => clearTimeout(timer)
  }, [paused, resending])
  if (team.invitations.length === 0) return null

  const revoke = (invitationId: string) =>
    unwrap(authClient.organization.cancelInvitation({ invitationId }))

  async function resend({
    id,
    email,
    role,
    jobId,
    jobRole,
  }: (typeof team.invitations)[number]) {
    // It may have expired, or been replaced, since the page was opened.
    const { invitations } = await queryClient.fetchQuery({
      ...teamQuery,
      // Offline it fails at once, instead of being sent some time later.
      networkMode: 'always',
    })
    setPaused(true)
    const current = invitations.find((row) => row.id === id)
    const newer =
      invitations.some((row) => row.email === email && !row.expired) &&
      `${email} also has a newer invitation. Resend that one, or revoke it first.`
    if (!current) {
      throw new Error(
        newer ||
          `The invitation for ${email} was revoked or accepted in the meantime.`,
      )
    }
    const works = !current.expired
    const sent = await unwrap(
      authClient.organization.inviteMember({
        organizationId: team.orgId,
        email,
        role: role as Role,
        // Better Auth only extends invitations that still work. Without this it
        // refuses when there is one.
        resend: works,
        ...(jobId && jobRole && { jobId, jobRole }),
      }),
      {
        USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION:
          newer ||
          // Admins do not see invitations for the owner role.
          `${email} also has a newer invitation, which only owners see. Ask an owner to revoke it first.`,
      },
    )
    if (works) return
    // Last, or a failure loses both.
    await revoke(id)
    renewed.current = sent?.id
  }

  return (
    <Section
      title="Pending invitations"
      description={
        team.emailIsSetUp
          ? undefined
          : 'This instance does not send email yet. Copy each link and share it yourself.'
      }
    >
      {/* The box around the table would cut off its outline. */}
      <div className="outline-offset-2 outline-ring has-[table:focus-visible]:outline-3 max-sm:*:overflow-visible">
        <Table
          aria-label="Pending invitations"
          // Takes the focus when a row goes away.
          tabIndex={-1}
          className="outline-none max-sm:block"
          // The roles are written out because some browsers drop them when the
          // parts are not laid out as a table, as on a phone.
          role="table"
        >
          <TableHeader role="rowgroup" className="max-sm:sr-only">
            <TableRow role="row">
              <TableHead role="columnheader">Email</TableHead>
              <TableHead role="columnheader">Role</TableHead>
              <TableHead role="columnheader">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody
            ref={rows}
            role="rowgroup"
            className={cn(
              'max-sm:block',
              // Not disabled: the keyboard stays with its row. At once, because
              // new rows have nothing to fade from.
              paused
                ? '[&_button]:pointer-events-none [&_button]:opacity-50 [&_button]:transition-none'
                : '[&_button]:transition',
            )}
          >
            {team.invitations.map((invitation) => {
              const { id, email, role, jobTitle, jobRole, expired, url } =
                invitation
              return (
                <TableRow
                  key={id}
                  role="row"
                  className="max-sm:block max-sm:py-3"
                >
                  <TableCell
                    role="cell"
                    className="min-w-48 font-semibold wrap-anywhere whitespace-normal max-sm:block max-sm:p-0"
                  >
                    {email}{' '}
                    {expired && <Badge variant="secondary">Expired</Badge>}
                  </TableCell>
                  <TableCell
                    role="cell"
                    className="min-w-40 wrap-anywhere whitespace-normal max-sm:block max-sm:p-0"
                  >
                    {labelFor(role)}
                    {jobTitle && jobRole && (
                      <div className="text-muted-foreground">
                        {jobRoles[jobRole]} on {jobTitle}
                      </div>
                    )}
                  </TableCell>
                  <TableCell
                    role="cell"
                    // On a phone the first word of each line is under the address.
                    className="text-right whitespace-normal max-sm:-ml-[18px] max-sm:block max-sm:p-0 max-sm:text-left xl:whitespace-nowrap max-sm:[&_button]:px-[18px]"
                  >
                    {!expired && (
                      <CopyButton
                        text={url}
                        variant="ghost"
                        size="sm"
                        aria-label={`Copy link for ${email}`}
                      />
                    )}
                    <Button
                      ref={(button) => {
                        if (!button || renewed.current !== id) return
                        renewed.current = undefined
                        button.focus()
                      }}
                      variant="ghost"
                      size="sm"
                      aria-label={`Resend invitation to ${email}`}
                      // Not disabled, which would lose the focus.
                      aria-disabled={resending}
                      className="aria-disabled:opacity-50 aria-disabled:delay-300"
                      onClick={async ({ currentTarget }) => {
                        if (resending) return
                        pressed.current = currentTarget
                        setResending(true)
                        const worked = await run(
                          () => resend(invitation),
                          team.emailIsSetUp
                            ? `Invitation sent to ${email}`
                            : 'Invitation renewed',
                        )
                        if (worked) onSettled(email)
                        setResending(false)
                      }}
                    >
                      Resend
                    </Button>
                    <ConfirmButton
                      label="Revoke"
                      ariaLabel={`Revoke invitation for ${email}`}
                      title={`Revoke the invitation for ${email}?`}
                      description="The link stops working."
                      focusWithoutSection={emailField}
                      onConfirm={async () => {
                        const worked = await run(
                          () => revoke(id),
                          'Invitation revoked',
                        )
                        if (worked && !expired) onSettled(email)
                      }}
                    />
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </Section>
  )
}
