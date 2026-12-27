import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton, CopyButton, useAction } from '#/components/actions.tsx'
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
import { teamQuery } from '#/lib/functions/organization.ts'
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

function TeamSettings() {
  return (
    <>
      <InviteSection />
      <MembersSection />
      <InvitationsSection />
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

function InviteSection() {
  const { data: team } = useSuspenseQuery(teamQuery)
  const queryClient = useQueryClient()
  const [formKey, setFormKey] = useState(0)
  const { form, errors, formError, pending } = useForm(
    inviteSchema,
    async ({ email, role }) => {
      // Or "Invitation created" of the last one stands above an error.
      toast.dismiss()
      await unwrap(
        authClient.organization.inviteMember({
          organizationId: team.orgId,
          email,
          role,
        }),
      )
      await queryClient.invalidateQueries({ queryKey: teamQuery.queryKey })
      toast.success(
        team.emailIsSetUp
          ? `Invitation sent to ${email}`
          : 'Invitation created',
      )
      setFormKey((key) => key + 1)
    },
  )

  return (
    <Section
      title="Invite a teammate"
      description="Members see the jobs they are on, and their role on each job decides what they can do. Admins can do everything on every job, and also manage the team and settings."
    >
      <form
        key={formKey}
        {...form}
        className="flex flex-wrap items-start gap-3"
      >
        <div className="min-w-60 flex-1">
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="off"
            error={errors.email}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="role">Role</Label>
          <RoleSelect
            id="role"
            name="role"
            defaultValue="member"
            allowOwner={team.viewerRole === 'owner'}
          />
        </div>
        <SubmitButton pending={pending} className="mt-5.5">
          Send invitation
        </SubmitButton>
      </form>
      <FormError>{formError}</FormError>
    </Section>
  )
}

function MembersSection() {
  const { data: team } = useSuspenseQuery(teamQuery)
  const run = useAction(teamQuery.queryKey)
  const viewerIsOwner = team.viewerRole === 'owner'

  return (
    <Section title="Members">
      <Table aria-label="Members">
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
    </Section>
  )
}

function InvitationsSection() {
  const { data: team } = useSuspenseQuery(teamQuery)
  const queryClient = useQueryClient()
  const run = useAction(teamQuery.queryKey)
  const [resending, setResending] = useState(false)
  /** The invitation that replaced an expired one. Its new row takes the focus. */
  const renewed = useRef<string>(undefined)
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
    const current = invitations.find((row) => row.id === id)
    const works = current?.expired === false
    const newer = invitations.some((row) => row.email === email && !row.expired)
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
        USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: newer
          ? `${email} also has a newer invitation. Resend that one, or revoke it first.`
          : // Admins do not see invitations for the owner role.
            `${email} also has a newer invitation, which only owners see. Ask an owner to revoke it first.`,
      },
    )
    if (works) return
    // Last, or a failure loses both.
    if (current) await revoke(id)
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
      <Table aria-label="Pending invitations">
        <TableHeader>
          <TableRow>
            <TableHead>Email</TableHead>
            <TableHead>Role</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {team.invitations.map((invitation) => {
            const { id, email, role, jobTitle, jobRole, expired, url } =
              invitation
            return (
              <TableRow key={id}>
                <TableCell className="min-w-48 font-semibold wrap-anywhere whitespace-normal">
                  {email}{' '}
                  {expired && <Badge variant="secondary">Expired</Badge>}
                </TableCell>
                <TableCell className="min-w-40 wrap-anywhere whitespace-normal">
                  {labelFor(role)}
                  {jobTitle && jobRole && (
                    <div className="text-muted-foreground">
                      {jobRoles[jobRole]} on {jobTitle}
                    </div>
                  )}
                </TableCell>
                <TableCell className="text-right whitespace-normal xl:whitespace-nowrap">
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
                    className="transition aria-disabled:opacity-50 aria-disabled:delay-300"
                    onClick={async () => {
                      if (resending) return
                      setResending(true)
                      await run(
                        () => resend(invitation),
                        team.emailIsSetUp
                          ? `Invitation sent to ${email}`
                          : 'Invitation renewed',
                      )
                      setResending(false)
                    }}
                  >
                    Resend
                  </Button>
                  <ConfirmButton
                    label="Revoke"
                    ariaLabel={`Revoke invitation for ${email}`}
                    title={`Revoke the invitation for ${email}?`}
                    description="The link in their email stops working."
                    onConfirm={() =>
                      run(() => revoke(id), 'Invitation revoked')
                    }
                  />
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </Section>
  )
}
