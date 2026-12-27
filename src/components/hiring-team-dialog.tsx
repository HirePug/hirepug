import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, isNotFound, useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ConfirmButton, useAction } from '#/components/actions.tsx'
import {
  NativeSelectField,
  SubmitButton,
  errorMessage,
  useForm,
} from '#/components/form.tsx'
import { WarningIcon } from '#/components/icons.tsx'
import { Initials, InitialsRow } from '#/components/initials.tsx'
import { LoadingPart } from '#/components/page.tsx'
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
import {
  addToTeam,
  changeTeamRole,
  hiringTeamQuery,
  jobsKey,
  removeFromTeam,
} from '#/lib/functions/jobs.ts'
import type { getHiringTeam } from '#/lib/functions/jobs.ts'
import { jobRoleSchema, jobRoles, newTeamMemberSchema } from '#/lib/jobs.ts'
import { canManage } from '#/lib/schemas.ts'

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
  const [saving, setSaving] = useState(false)
  const root = useRef<HTMLDivElement>(null)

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
  const { team, others, viewerId, canChange, canInvite } = data

  /** `next` selects what gets the focus afterwards, if it is still there. */
  async function change(next: string, ...args: Parameters<typeof run>) {
    setSaving(true)
    const done = await run(...args)
    // First, because nothing in here can have the focus until then.
    flushSync(() => setSaving(false))
    const found = root.current?.querySelector<HTMLElement>(next)
    if (found) found.focus()
    else focusTitle()
    return done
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

  const setRole = (person: Person, value: string) => {
    const role = jobRoleSchema.parse(value)
    const lead = team.find((row) => row.role === 'lead')
    return change(
      inRow(person),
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
  }

  return (
    <div
      ref={root}
      className="grid gap-5 transition-opacity inert:opacity-50 inert:delay-300"
      inert={saving}
    >
      {canChange &&
        (others.length > 0 ? (
          <AddPerson
            others={others}
            onAdd={(person, role) =>
              change(
                '[name=userId]',
                () => addToTeam({ data: { jobId, userId: person.id, role } }),
                `${person.name} was added to the hiring team`,
              )
            }
          />
        ) : (
          <p>
            Everyone in your company is on this team.{' '}
            {canInvite ? (
              <Link
                to="/settings/team"
                className="font-semibold text-link underline underline-offset-2"
              >
                Invite a teammate
              </Link>
            ) : (
              'Ask an owner or admin to invite someone new.'
            )}
          </p>
        ))}
      <ul aria-label="People on this team" className="border-t border-border">
        {team.map((person) => {
          const warning =
            person.role === 'can_create' &&
            interviewsLeft(person, person.id === viewerId)
          return (
            <li
              key={person.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-2.5"
            >
              <div className="flex min-w-0 flex-[1_1_200px] items-center gap-3">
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
                    <Select
                      value={person.role}
                      onValueChange={(value) => setRole(person, value)}
                    >
                      <SelectTrigger
                        size="sm"
                        data-role-of={person.id}
                        aria-label={`Role of ${person.name}`}
                        className="w-36"
                        savesAtOnce
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(jobRoles).map(([role, label]) => (
                          <SelectItem key={role} value={role}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <ConfirmButton
                      {...removalText(person, person.id === viewerId)}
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
          Every job needs a lead.
          {canChange && ' To change it, choose Job lead for someone else.'}
        </p>
      </div>
    </div>
  )
}

const roleTexts = [
  ['Job lead and Full access', 'can do everything on this job.'],
  ['Can hire', 'works with the candidates, but cannot change the job.'],
  ['Can review', 'sees the candidates, and adds notes and evaluations.'],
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
      className="grid items-start gap-3 sm:grid-cols-[1fr_9rem_auto]"
    >
      <NativeSelectField label="Person" name="userId" error={errors.userId}>
        <option value="">Choose a person</option>
        {others.map((person) => (
          <option key={person.id} value={person.id}>
            {person.name} ({person.email})
          </option>
        ))}
      </NativeSelectField>
      <NativeSelectField label="Role" name="role" defaultValue="can_review">
        {newRoles.map((role) => (
          <option key={role} value={role}>
            {jobRoles[role]}
          </option>
        ))}
      </NativeSelectField>
      <SubmitButton pending={pending} className="justify-self-start sm:mt-6.25">
        Add
      </SubmitButton>
    </form>
  )
}
