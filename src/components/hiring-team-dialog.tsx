import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, isNotFound, useNavigate } from '@tanstack/react-router'
import { cn } from 'cn'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ComponentProps } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { ConfirmButton, useAction } from '#/components/actions.tsx'
import {
  Field,
  FormError,
  NativeSelectField,
  SubmitButton,
  errorMessage,
  unwrap,
  useForm,
} from '#/components/form.tsx'
import { WarningIcon } from '#/components/icons.tsx'
import { Initials, InitialsRow } from '#/components/initials.tsx'
import { LoadingPart } from '#/components/page.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '#/components/ui/dialog.tsx'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select.tsx'
import { authClient } from '#/lib/auth-client.ts'
import {
  addToTeam,
  changeTeamRole,
  hiringTeamQuery,
  jobsKey,
  removeFromTeam,
} from '#/lib/functions/jobs.ts'
import type { getHiringTeam } from '#/lib/functions/jobs.ts'
import { isHiddenInvitation } from '#/lib/functions/organization.ts'
import { jobRoleSchema, jobRoles, newTeamMemberSchema } from '#/lib/jobs.ts'
import { canManage, inviteSchema } from '#/lib/schemas.ts'

type HiringTeam = Awaited<ReturnType<typeof getHiringTeam>>
type Person = HiringTeam['team'][number]

const inRow = ({ id }: Person) => `[data-role-of="${id}"]`

/** The button in the header of a job, and the dialog that it opens. */
export function HiringTeamDialog({
  jobId,
  people,
  disabled,
}: {
  jobId: string
  /** The lead first. */
  people: { id: string; name: string }[]
  disabled: boolean
}) {
  const title = useRef<HTMLHeadingElement>(null)
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="group -mx-2 px-2"
          disabled={disabled}
        >
          <InitialsRow people={people} />
          <span>
            Hiring team{' '}
            <span className="sr-only">
              of {people.length} {people.length === 1 ? 'person' : 'people'}
            </span>
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] gap-5 overflow-y-auto sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1} className="pr-10 outline-none">
            Hiring team
          </DialogTitle>
          <DialogDescription>
            Owners and admins can do everything on every job, also when they are
            not on its team.
          </DialogDescription>
        </DialogHeader>
        <Team jobId={jobId} focusTitle={() => title.current?.focus()} />
      </DialogContent>
    </Dialog>
  )
}

function Team({
  jobId,
  focusTitle,
}: {
  jobId: string
  focusTitle: () => void
}) {
  const { data, error, refetch } = useQuery({
    ...hiringTeamQuery(jobId),
    // The whole page goes away when they were taken off the job.
    throwOnError: (failure) => isNotFound(failure),
  })
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const run = useAction(jobsKey)
  /** While a role is saved, the id of that person: their row keeps the focus. */
  const [saving, setSaving] = useState<boolean | string>(false)
  const [inviting, setInviting] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const focusWasInRow = useRef(false)

  /** Nothing in here has the focus: the page has it, or the dialog, which both
   * are around this. */
  const focusIsLost = () => document.activeElement?.contains(root.current)

  // After each render, because a row goes away in one.
  useEffect(() => {
    if (!focusWasInRow.current) return
    focusWasInRow.current = false
    // The menu or question of the row lets go of the focus in a timeout too, set
    // just before this one. Until then the dialog does not notice a new focus,
    // and Shift+Tab would leave it.
    setTimeout(() => {
      if (focusIsLost()) focusTitle()
    })
  })

  if (!data) {
    return error ? (
      <div role="alert" className="grid justify-items-start gap-3">
        <p>{errorMessage(error)}</p>
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          Try again
        </Button>
      </div>
    ) : (
      <LoadingPart />
    )
  }
  const {
    team,
    others,
    invitations,
    viewerId,
    canChange,
    canChooseLead,
    canInvite,
    orgId,
    emailIsSetUp,
  } = data

  const busy = saving !== false

  /** Focuses what `next` selects, if it is there once `update` is shown. With
   * `ifLost`, only when nothing in here has the focus by then: the person can
   * have moved on. */
  function focusAfter(next: string, update: () => void, ifLost = false) {
    flushSync(update)
    if (ifLost && !focusIsLost()) return
    const found = root.current?.querySelector<HTMLElement>(next)
    if (found) found.focus()
    else focusTitle()
  }

  /** Just before the menu and button of a row go away. */
  function noteFocus(person: Person) {
    const row = root.current?.querySelector(inRow(person))?.closest('li')
    const dialog = root.current?.closest('[role=dialog]')
    if (
      row?.contains(document.activeElement) ||
      // The focus is in a menu or question, which are not in the dialog, or on
      // its way back from one that closes.
      !dialog?.contains(document.activeElement)
    )
      focusWasInRow.current = true
  }

  /** `next` selects what gets the focus afterwards. */
  async function change(next: string, ...args: Parameters<typeof run>) {
    setSaving(true)
    const done = await run(...args)
    // Nothing in here can have the focus until then.
    focusAfter(next, () => setSaving(false))
    return done
  }

  /** Fails with the message for the form. */
  async function invite(email: string, jobRole: NewRole) {
    // Or "Invitation created" of the last one stands above an error.
    toast.dismiss()
    setSaving(true)
    try {
      await unwrap(
        authClient.organization.inviteMember({
          organizationId: orgId,
          email,
          role: 'member',
          jobId,
          jobRole,
        }),
        {
          USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION:
            'This person is already in your company. Choose them from the list, or change their role below.',
          USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION: async () =>
            (await isHiddenInvitation(queryClient, email))
              ? 'This person already has an invitation, which only owners see. Add them to this job when they have joined, or ask an owner to revoke it first.'
              : 'This person already has an invitation. Add them to this job when they have joined, or revoke it in Settings, Team first.',
        },
      )
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      toast.success(
        emailIsSetUp
          ? `Invitation sent to ${email}`
          : 'Invitation created. Copy the link in Settings, Team and share it yourself.',
      )
    } catch (cause) {
      // They may have joined, or the viewer may not invite any more.
      await queryClient.invalidateQueries({ queryKey: jobsKey })
      const now = queryClient.getQueryState(hiringTeamQuery(jobId).queryKey)
      // Then the form, and its message, are gone. Or the dialog was closed.
      if (!root.current || !now?.data?.canInvite) {
        toast.error(errorMessage(cause))
      }
      throw cause
    } finally {
      focusAfter('[name=email]', () => setSaving(false))
    }
  }

  const remove = (person: Person) =>
    change(
      inRow(person),
      async () => {
        await removeFromTeam({ data: { jobId, userId: person.id } })
        if (person.id === viewerId && !canManage(person.companyRole)) {
          // Before anything reloads: this job is not there for them any more.
          await navigate({ to: '/dashboard/jobs' })
          queryClient.removeQueries({ queryKey: jobsKey, type: 'inactive' })
        }
      },
      `${person.name} was removed from the hiring team`,
    )

  const setRole = async (person: Person, value: string) => {
    const role = jobRoleSchema.parse(value)
    const lead = team.find((row) => row.role === 'lead')
    setSaving(person.id)
    await run(
      () => changeTeamRole({ data: { jobId, userId: person.id, role } }),
      role === 'lead'
        ? `${person.name} is now the job lead. ${lead?.name} has full access.`
        : [
            `${person.name} now has the role ${jobRoles[role]}`,
            role === 'can_create' &&
              interviewsLeft(person, person.id === viewerId),
          ]
            .filter(Boolean)
            .join('. '),
    )
    focusAfter(inRow(person), () => setSaving(false), true)
  }

  return (
    <div
      ref={root}
      className={cn(
        // What is off in it does not fade twice.
        'grid gap-5 transition-opacity **:aria-disabled:opacity-100!',
        saving && 'opacity-50 delay-300',
      )}
    >
      {canChange && (
        <div className="grid justify-items-start gap-3" inert={busy}>
          {others.length === 0 && (
            <p>
              Everyone in your company is on this team.
              {!canInvite && ' Ask an owner or admin to invite someone new.'}
            </p>
          )}
          {canInvite && inviting ? (
            <InvitePerson onInvite={invite} />
          ) : (
            others.length > 0 && (
              <AddPerson
                others={others}
                onAdd={(person, role) =>
                  change(
                    '[name=userId]',
                    () =>
                      addToTeam({ data: { jobId, userId: person.id, role } }),
                    `${person.name} was added to the hiring team`,
                  )
                }
              />
            )
          )}
          {canInvite && (!inviting || others.length > 0) && (
            <Button
              variant="link"
              size="sm"
              onClick={() =>
                focusAfter(inviting ? '[name=userId]' : '[name=email]', () =>
                  setInviting(!inviting),
                )
              }
            >
              {inviting ? 'Choose a colleague' : 'Invite someone new'}
            </Button>
          )}
        </div>
      )}
      <ul aria-label="People on this team" className="border-t border-border">
        {team.map((person) => {
          const warning =
            person.role === 'can_create' &&
            interviewsLeft(person, person.id === viewerId)
          return (
            <li
              key={person.id}
              inert={busy && saving !== person.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-2.5"
            >
              <div className="flex min-w-0 flex-[1_1_100%] items-center gap-3 sm:flex-[1_1_200px]">
                <Initials name={person.name} />
                <div className="min-w-0">
                  <div className="font-semibold wrap-anywhere">
                    {person.name}
                    {person.id === viewerId && ' (you)'}
                  </div>
                  {canManage(person.companyRole) && (
                    <div className="text-[15px] text-muted-foreground">
                      {person.companyRole === 'owner' ? 'Owner' : 'Admin'}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex min-h-11 flex-wrap items-center gap-2 sm:w-62">
                {canChange && person.role !== 'lead' ? (
                  <>
                    <RoleMenu
                      busy={busy}
                      value={person.role}
                      onValueChange={(value) => setRole(person, value)}
                      onGoAway={() => noteFocus(person)}
                    >
                      <SelectTrigger
                        size="sm"
                        data-role-of={person.id}
                        // Not disabled, which would lose the focus.
                        aria-disabled={busy}
                        aria-label={`Role of ${person.name}`}
                        className="w-36"
                        savesAtOnce
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(jobRoles)
                          .filter(([role]) => canChooseLead || role !== 'lead')
                          .map(([role, label]) => (
                            <SelectItem key={role} value={role}>
                              {label}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </RoleMenu>
                    <ConfirmButton
                      {...removalText(person, person.id === viewerId)}
                      busy={busy}
                      onConfirm={() => remove(person)}
                    />
                  </>
                ) : (
                  jobRoles[person.role]
                )}
              </div>
              {warning && (
                <p className="flex basis-full items-start gap-1.5 text-sm font-semibold text-destructive">
                  <WarningIcon className="mt-0.5 size-4 shrink-0" />
                  {warning}
                </p>
              )}
            </li>
          )
        })}
      </ul>
      {invitations.length > 0 && (
        <section className="grid justify-items-start gap-2" inert={busy}>
          <h3 className="font-semibold">Invited</h3>
          <ul aria-label="Invited" className="w-full border-t border-border">
            {invitations.map(({ id, email, jobRole, expired }) => (
              <li
                key={id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-2.5"
              >
                <div className="min-w-0 flex-[1_1_100%] wrap-anywhere sm:flex-[1_1_200px]">
                  {email}{' '}
                  {expired && <Badge variant="secondary">Expired</Badge>}
                </div>
                <div className="sm:w-62">{jobRole && jobRoles[jobRole]}</div>
              </li>
            ))}
          </ul>
          {!emailIsSetUp && (
            <p className="text-[15px] leading-[1.45] text-muted-foreground">
              This instance does not send email yet. Copy the link in Settings,
              Team and share it yourself.
            </p>
          )}
          <Button asChild variant="link" size="sm">
            <Link to="/settings/team">Manage invitations</Link>
          </Button>
        </section>
      )}
      <div className="grid gap-2 text-[15px] leading-[1.45] text-muted-foreground">
        <dl className="grid gap-1">
          {roleTexts.map(([who, text]) => (
            <div key={who}>
              <dt className="inline font-semibold text-foreground">{who}:</dt>{' '}
              <dd className="inline">{text}</dd>
            </div>
          ))}
        </dl>
        <p>
          Job leads and people with full access or Can hire also see the talent
          pool of the whole company.
        </p>
        <p>
          Every job needs a lead. Only the lead, owners and admins can choose
          another one.
          {canChooseLead && ' To do so, choose Job lead for someone else.'}
        </p>
      </div>
    </div>
  )
}

/** Each menu knows itself whether it is open, so one that goes away, such as
 * when a teammate removes the person, is closed when it comes back. */
function RoleMenu({
  busy,
  onGoAway,
  ...props
}: ComponentProps<typeof Select> & {
  busy: boolean
  /** Called while the row is still on the page. */
  onGoAway: () => void
}) {
  const [open, setOpen] = useState(false)
  // A layout effect, because the others are cleaned up after the row is gone.
  useLayoutEffect(() => onGoAway, [])
  return (
    <Select
      {...props}
      open={open}
      onOpenChange={(next) => setOpen(next && !busy)}
    />
  )
}

const roleTexts = [
  ['Job lead', 'can do everything on this job, and reads private notes.'],
  [
    'Full access',
    'can do everything on this job, except choose the job lead and read the private notes of others.',
  ],
  ['Can hire', 'works with the candidates, but cannot change the job.'],
  [
    'Can review',
    'sees the candidates but not their emails, and adds notes and reviews.',
  ],
  [
    'Can create',
    'edits and publishes the job post and its form, but does not see candidates.',
  ],
] as const

/** A warning about planned interviews for someone who stops seeing the
 * candidates. False without any, and for owners and admins, who always do. */
const interviewsLeft = (person: Person, isViewer: boolean, of = '') => {
  const planned = person.plannedInterviews ?? 0
  return (
    planned > 0 &&
    !canManage(person.companyRole) &&
    `${isViewer ? 'You' : 'They'} are still an interviewer in ${planned} planned ${planned === 1 ? 'interview' : 'interviews'}${of}, and will not hear about changes to ${planned === 1 ? 'it' : 'them'}.`
  )
}

function removalText(person: Person, isViewer: boolean) {
  const texts = isViewer
    ? {
        label: 'Leave',
        ariaLabel: 'Leave this hiring team',
        title: 'Leave this hiring team?',
      }
    : {
        label: 'Remove',
        ariaLabel: `Remove ${person.name}`,
        title: `Remove ${person.name} from this hiring team?`,
      }
  const who = isViewer ? 'You' : 'They'
  if (canManage(person.companyRole)) {
    return {
      ...texts,
      description: `${who} can still see this job, because owners and admins see every job. ${who} will no longer get emails about its new applications.`,
    }
  }
  const warning = interviewsLeft(person, isViewer, ' for this job')
  return {
    ...texts,
    description: [
      `${who} lose access to this job right away. ${isViewer ? 'Your' : 'Their'} notes and activity stay.`,
      warning &&
        `${warning} Choose someone else for ${person.plannedInterviews === 1 ? 'that one' : 'those'} first.`,
    ]
      .filter(Boolean)
      .join(' '),
  }
}

type NewRole = (typeof newRoles)[number]
const newRoles = newTeamMemberSchema.shape.role.options

const RoleField = () => (
  <NativeSelectField label="Role" name="role" defaultValue="can_review">
    {newRoles.map((role) => (
      <option key={role} value={role}>
        {jobRoles[role]}
      </option>
    ))}
  </NativeSelectField>
)

const newInvitationSchema = inviteSchema.extend({
  role: newTeamMemberSchema.shape.role,
})

function InvitePerson({
  onInvite,
}: {
  onInvite: (email: string, role: NewRole) => Promise<void>
}) {
  const ref = useRef<HTMLFormElement>(null)
  const { form, errors, formError, pending } = useForm(
    newInvitationSchema,
    async ({ email, role }) => {
      await onInvite(email, role)
      ref.current?.reset()
    },
  )
  const [before, after] = (formError ?? '').split('Settings, Team')
  return (
    <>
      <form
        {...form}
        ref={ref}
        className="grid w-full items-start gap-3 sm:grid-cols-[9rem_1fr]"
      >
        <div className="sm:col-span-full">
          <Field
            label="Email"
            name="email"
            type="email"
            autoComplete="off"
            error={errors.email}
          />
        </div>
        <RoleField />
        <SubmitButton
          pending={pending}
          className="justify-self-start sm:mt-6.25"
        >
          Send invitation
        </SubmitButton>
      </form>
      <FormError>
        {before}
        {after && (
          <Link
            to="/settings/team"
            className="text-link underline underline-offset-2"
          >
            Settings, Team
          </Link>
        )}
        {after}
      </FormError>
    </>
  )
}

function AddPerson({
  others,
  onAdd,
}: {
  others: HiringTeam['others']
  /** Returns whether it worked. */
  onAdd: (
    person: HiringTeam['others'][number],
    role: NewRole,
  ) => Promise<boolean>
}) {
  const ref = useRef<HTMLFormElement>(null)
  const { form, errors, pending } = useForm(
    newTeamMemberSchema,
    async ({ userId, role }) => {
      const person = others.find((row) => row.id === userId)
      if (person && (await onAdd(person, role))) ref.current?.reset()
    },
  )
  return (
    <form
      {...form}
      ref={ref}
      className="grid w-full items-start gap-3 sm:grid-cols-[1fr_9rem_auto]"
    >
      <NativeSelectField label="Person" name="userId" error={errors.userId}>
        <option value="">Choose a person</option>
        {others.map((person) => (
          <option key={person.id} value={person.id}>
            {person.name} ({person.email})
          </option>
        ))}
      </NativeSelectField>
      <RoleField />
      <SubmitButton pending={pending} className="justify-self-start sm:mt-6.25">
        Add
      </SubmitButton>
    </form>
  )
}
