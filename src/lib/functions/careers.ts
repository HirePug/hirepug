import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import {
  getRequestHeader,
  getRequestHeaders,
  setResponseStatus,
} from '@tanstack/react-start/server'
import { isbot } from 'isbot'
import { z } from 'zod'
import { noAddress } from '#/lib/address.ts'
import {
  CAPTCHA_FIELD,
  TRAP_FIELD,
  answersSchema,
  applicationSchema,
  jobLinkSchema,
} from '#/lib/application.ts'
import { linkNotSent, socialNetworks } from '#/lib/careers.ts'
import { rsvpAnswers, whenText } from '#/lib/interviews.ts'
import { logoUrl } from '#/lib/functions/session.ts'
import { isShown } from '#/lib/page-sections.ts'
import { isUuid } from '#/lib/schemas.ts'
import {
  readResume,
  receiveApplication,
  sendJobLink,
} from '#/server/applications.ts'
import { getAuth } from '#/server/auth.ts'
import { makeChallenge, passesCaptcha } from '#/server/captcha.ts'
import { domainCompany, isOnOtherDomain } from '#/server/careers-url.ts'
import { requestIp } from '#/server/client-ip.ts'
import { careersUrl } from '#/server/db/custom-domains.ts'
import {
  findJob,
  findJobByAddress,
  findOpenJob,
  listOpenDepartments,
  listOpenJobs,
  listOpenLocations,
  listPublicQuestions,
} from '#/server/db/jobs.ts'
import {
  findMembership,
  findOrganizationBySlug,
} from '#/server/db/organizations.ts'
import { addJobView } from '#/server/db/job-views.ts'
import { listSections } from '#/server/db/page-sections.ts'
import { getBilling, isReadOnly } from '#/server/db/billing.ts'
import {
  allowApplication,
  allowRsvp,
  refuseJobLink,
} from '#/server/db/rate-limit.ts'
import { findInvitation, saveRsvp } from '#/server/db/rsvp.ts'
import type { organization as organizationTable } from '#/server/db/schema.ts'
import { getEnv } from '#/server/env.ts'
import { logError } from '#/server/log-error.ts'
import { readRsvpToken } from '#/server/rsvp-link.ts'

// Everything here is public: no function may return private data.

async function publicOrganization(row: typeof organizationTable.$inferSelect) {
  const { APP_URL, SHOW_POWERED_BY } = getEnv()
  const logo = logoUrl(row.id, row.logoKey)
  const billing = await getBilling(row.id)
  return {
    slug: row.slug,
    name: row.name,
    website: row.website,
    // Pages load it from their own hostname: their policy allows no other.
    logoPath: logo,
    // A full address, because link previews and search engines need one.
    logoUrl: logo && APP_URL + logo,
    brandColor: row.brandColor,
    privacyPolicyUrl: row.privacyPolicyUrl,
    socialLinks: socialNetworks.flatMap(({ key, name }) => {
      const url = row[key]
      return url ? [{ name, url }] : []
    }),
    // The widget opens jobs on the careers page when this is 'page'.
    embedOpen: row.embedOpen,
    // With billing off, the setting alone decides. With HirePug Cloud, some
    // plans let the organization hide it.
    showPoweredBy: billing
      ? !(billing.canHideBranding && row.hideBranding)
      : SHOW_POWERED_BY,
    // A lapsed plan keeps the pages but takes no applications.
    acceptingApplications: !billing?.readOnly,
  }
}

export const getCareersPage = createServerFn()
  // The widget does not ask for the sections: it is part of a website.
  .validator(
    z.object({ orgSlug: z.string(), withSections: z.boolean().optional() }),
  )
  .handler(async ({ data: { orgSlug, withSections } }) => {
    if (isOnOtherDomain(orgSlug)) throw notFound()
    const organization = await findOrganizationBySlug(orgSlug)
    if (!organization) throw notFound()
    const [url, jobs, departments, locations] = await Promise.all([
      careersUrl(organization.slug),
      listOpenJobs(organization.id),
      listOpenDepartments(organization.id),
      listOpenLocations(organization.id),
    ])
    return {
      url,
      organization: await publicOrganization(organization),
      intro: organization.careersIntro,
      departments,
      locations,
      jobs: jobs.map(({ updatedAt, ...job }) => ({
        ...job,
        url: `${url}/${job.slug}`,
      })),
      sections: withSections ? await publicSections(organization.id, null) : [],
    }
  })

/** What a page shows: of the careers page, or a job's own. */
const publicSections = async (orgId: string, jobId: string | null) =>
  (await listSections(orgId, jobId)).filter(isShown)

/** The console driver only prints emails, so nobody may be promised one. */
const deliversEmail = () => getEnv().EMAIL_DRIVER !== 'console'

async function publicJob({
  job,
  organization,
  department,
  location,
}: NonNullable<Awaited<ReturnType<typeof findJobByAddress>>>) {
  const {
    organizationId,
    createdBy,
    createdAt,
    updatedAt,
    slug,
    closesAtTimeZone,
    departmentId,
    locationId,
    confirmationTemplateId,
    hasOwnSections,
    ...details
  } = job
  const shown = await publicOrganization(organization)
  return {
    url: `${await careersUrl(organization.slug)}/${slug ?? job.id}`,
    organization: shown,
    job: { ...details, department, location },
    questions: await listPublicQuestions(job.id),
    /** The box to be kept for future openings. */
    retentionConsent: {
      text: organization.retentionConsentText,
      required: organization.retentionConsentRequired,
    },
    // Sent back with the form, see MIN_FILL_MS.
    openedAt: Date.now(),
    /** Whether the forms need a solution, see lib/captcha.ts. */
    captcha: getEnv().CAPTCHA_DRIVER !== 'none',
    canEmailLink:
      job.status === 'open' &&
      shown.acceptingApplications &&
      deliversEmail() &&
      (await getBilling(organization.id))?.visitorEmailLimit !== 0,
  }
}
export type PublicJob = Awaited<ReturnType<typeof publicJob>>

/** The company that a wrong address is under, if there is one. */
export const getCompanyName = createServerFn()
  .validator(z.object({ orgSlug: z.string() }))
  .handler(async ({ data: { orgSlug } }) =>
    isOnOtherDomain(orgSlug)
      ? undefined
      : (await findOrganizationBySlug(orgSlug))?.name,
  )

const jobAddress = z.object({ orgSlug: z.string(), jobSlug: z.string() })

/** The public job page. Jobs that are not open are only for
 * team members who can see them. For everyone else the answer is the same as for
 * a job that never was: only the company's name. So it is for everyone on a
 * company's own domain. */
export const getPublicJob = createServerFn()
  .validator(jobAddress)
  .handler(async ({ data }) => {
    if (isOnOtherDomain(data.orgSlug)) throw notFound()
    const found = await findJobByAddress(data.orgSlug, data.jobSlug)
    if (!found) {
      const company = await findOrganizationBySlug(data.orgSlug)
      throw notFound({ data: company?.name })
    }
    const { job, organization } = found
    if (job.status !== 'open') {
      const session =
        !domainCompany.getStore() &&
        (await getAuth().api.getSession({ headers: getRequestHeaders() }))
      const membership =
        session && (await findMembership(session.user.id, organization.id))
      // Also undefined when they are in another organization.
      const visible = membership && (await findJob(membership, job.id))
      if (!visible) throw notFound({ data: organization.name })
    }
    return {
      ...(await publicJob(found)),
      address: publicAddress(found),
      sections: await publicSections(
        organization.id,
        job.hasOwnSections ? job.id : null,
      ),
    }
  })

/**
 * The address for search engines, if the job is in public lists. For a remote
 * job only the country, because nobody works at the rest.
 */
function publicAddress({
  job,
  address,
}: NonNullable<Awaited<ReturnType<typeof findJobByAddress>>>) {
  if (job.status !== 'open' || job.visibility !== 'public' || !address) return
  return job.workplaceType === 'remote'
    ? { ...noAddress, countryCode: address.countryCode }
    : address
}

/** The same for the widget, which never reads the session. */
export const getEmbeddedJob = createServerFn()
  .validator(jobAddress)
  .handler(async ({ data }) => {
    const found = await findJobByAddress(data.orgSlug, data.jobSlug)
    if (found?.job.status !== 'open') throw notFound()
    return publicJob(found)
  })

const saveJobView = createServerFn({ method: 'POST' })
  .validator(jobAddress)
  .handler(async ({ data }) => {
    if (isOnOtherDomain(data.orgSlug)) throw notFound()
    const browser = getRequestHeader('user-agent')
    if (!browser || isbot(browser)) return
    try {
      await addJobView(data.orgSlug, data.jobSlug)
    } catch (error) {
      logError('[views] could not count a view:', error)
    }
  })

/** Counts that someone opened a job's page. Nothing waits for it, and the page
 * works without it. */
const countJobView = (address: z.output<typeof jobAddress>) =>
  void saveJobView({ data: address }).catch(() => {})

/**
 * For the routes of a job's page. Not in what loads the page: that also runs
 * ahead, when the pointer is on a link, and a click then may not load it again.
 */
export const countsViews = {
  // Runs on the server for an address, and in the browser for a click.
  onEnter: ({
    status,
    params,
  }: {
    status: string
    params: z.output<typeof jobAddress>
  }) => {
    if (status === 'success') countJobView(params)
  },
  /** For the loader: from one job straight to another, as with a jump in the
   * history, the route stays. */
  onLoad: (cause: string, params: z.output<typeof jobAddress>) => {
    if (cause === 'stay') countJobView(params)
  },
}

// People need longer than this to apply. Bots do not.
// shortcut: a bot can send an old timestamp. CAPTCHA_DRIVER stops those.
const MIN_FILL_MS = 3000

type VisitorForm = Record<string, FormDataEntryValue>

function readForm(data: unknown): VisitorForm {
  if (!(data instanceof FormData)) throw new Error('Expected a form.')
  return Object.fromEntries(data)
}

/** The open job that a visitor's form is about. Refuses bots. */
async function findJobOfForm(data: VisitorForm, what: 'application' | 'email') {
  const jobId = String(data.jobId)
  const found = isUuid(jobId) ? await findOpenJob(jobId) : undefined
  if (!found || isOnOtherDomain(found.organization.slug)) {
    setResponseStatus(409)
    throw new Error('This job is no longer accepting applications.')
  }
  if (await isReadOnly(found.organization.id)) {
    setResponseStatus(409)
    throw new Error('This job is not accepting applications right now.')
  }

  if (data[TRAP_FIELD]) {
    setResponseStatus(400)
    throw new Error(
      `We could not send your ${what}. Reload the page and try again.`,
    )
  }
  const openedAt = Number(data.openedAt)
  if (!openedAt || Date.now() - openedAt < MIN_FILL_MS) {
    setResponseStatus(400)
    throw new Error('That was very fast. Wait a moment, then send it again.')
  }
  if (!(await passesCaptcha(data[CAPTCHA_FIELD]))) {
    setResponseStatus(400)
    throw new Error('The spam check did not work. Please send it again.')
  }
  return found
}

/** A new challenge for each time a form is sent. Undefined when the check is
 * off. A POST, so that nothing on the way keeps the answer. */
export const getChallenge = createServerFn({ method: 'POST' }).handler(() =>
  makeChallenge(),
)

export const submitApplication = createServerFn({ method: 'POST' })
  .validator(readForm)
  .handler(async ({ data }) => {
    const { job, organization } = await findJobOfForm(data, 'application')

    const form = applicationSchema(
      job.formFields,
      organization.retentionConsentRequired,
    ).safeParse(data)
    const answers = answersSchema(await listPublicQuestions(job.id)).safeParse(
      data,
    )
    if (!form.success || !answers.success) {
      // The browser checks the same rules, so they must have changed.
      setResponseStatus(400)
      throw new Error(
        'This form has changed since you opened it. Copy your answers, then reload the page.',
      )
    }

    const { resume, consent, retentionConsent, ...fields } = form.data
    const upload = await readResume(resume)

    if (!(await allowApplication(requestIp()))) {
      setResponseStatus(429)
      throw new Error(
        'Too many applications from your network. Try again in ten minutes.',
      )
    }

    await receiveApplication(organization, job, {
      ...fields,
      source: data.source === 'embed' ? 'embed' : 'careers_page',
      consentGivenAt: new Date(),
      retentionConsentAt: retentionConsent && new Date(),
      resume: upload,
      answers: Object.entries(answers.data).flatMap(([questionId, value]) =>
        value ? [{ questionId, value }] : [],
      ),
    })
  })

/** Emails a visitor the link to a job. The address is not kept. */
export const emailJobLink = createServerFn({ method: 'POST' })
  .validator(readForm)
  .handler(async ({ data }) => {
    const { job, organization } = await findJobOfForm(data, 'email')
    const form = jobLinkSchema.safeParse(data)
    if (!form.success) {
      setResponseStatus(400)
      throw new Error('Enter a valid email address.')
    }
    const { email } = form.data

    if (!deliversEmail()) {
      setResponseStatus(409)
      throw new Error(linkNotSent)
    }
    const refused = await refuseJobLink(requestIp(), email, organization.id)
    if (refused) {
      setResponseStatus(429)
      throw new Error(
        {
          ip: 'Too many requests from your network. Try again in ten minutes.',
          email: 'Too many emails to this address. Try again in an hour.',
          company: linkNotSent,
        }[refused],
      )
    }
    if (!(await sendJobLink(organization, job, email)))
      throw new Error(linkNotSent)
  })

/** Whether this is the address of a server function that a company's own domain
 * answers, see start.ts. There, each of these refuses what is about another
 * company. */
export const isForCareersPages = (pathname: string): boolean =>
  [
    getCareersPage,
    getPublicJob,
    getCompanyName,
    saveJobView,
    getChallenge,
    submitApplication,
    emailJobLink,
  ].some(({ url }) => url === pathname)

/** What a candidate sees of their interview. Not who they are, who else is there
 * or where it is: the link can be forwarded. */
const publicRsvpPage = async ({
  organization,
  jobTitle,
  startsAt,
  timeZone,
  durationMinutes,
  answer,
}: NonNullable<Awaited<ReturnType<typeof findInvitation>>>) => ({
  organization: await publicOrganization(organization),
  jobTitle,
  startsAt,
  when: whenText(startsAt, timeZone),
  durationMinutes,
  answer,
})

/** The page behind a link in an invitation. Changes nothing: mail programs open
 * links too. */
export const getRsvpPage = createServerFn()
  .validator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    const link = readRsvpToken(data.token)
    const found = link && (await findInvitation(link.interviewId))
    if (!found) throw notFound()
    return { ...(await publicRsvpPage(found)), linkAnswer: link.answer }
  })

/** Either link can save either answer. Returns the interview as it is now. */
export const sendRsvp = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      token: z.string(),
      answer: z.enum(rsvpAnswers),
      /** The time on the page, which the answer is about. */
      startsAt: z.date(),
    }),
  )
  .handler(async ({ data: { token, answer, startsAt } }) => {
    const link = readRsvpToken(token)
    if (link && !(await allowRsvp(requestIp()))) {
      setResponseStatus(429)
      throw new Error(
        'Too many answers from your network. Try again in ten minutes.',
      )
    }
    const found = link && (await saveRsvp(link.interviewId, answer, startsAt))
    if (!found) {
      setResponseStatus(409)
      throw new Error('This link does not work any more.')
    }
    return publicRsvpPage(found)
  })
