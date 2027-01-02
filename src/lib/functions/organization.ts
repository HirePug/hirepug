import { queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'
import { logoUrl } from '#/lib/functions/session.ts'
import { detectImage } from '#/lib/image-type.ts'
import { defaultStagesSchema } from '#/lib/jobs.ts'
import { requireAdmin, requireUser } from '#/lib/middleware.ts'
import { careersSettingsSchema, slugSchema } from '#/lib/schemas.ts'
import { plans } from '#/server/billing/plans.ts'
import { embedScriptUrl, usualCareersUrl } from '#/server/careers-url.ts'
import { getBilling } from '#/server/db/billing.ts'
import {
  careersUrl,
  findCareersHostname,
  getCustomDomain,
} from '#/server/db/custom-domains.ts'
import {
  listOpenDepartments,
  listOpenLocations,
  listOpenJobs,
} from '#/server/db/jobs.ts'
import {
  countOrganizationData,
  findOrganization,
  isSlugTaken,
  listMembers,
  listPendingInvitations,
  setEmbedOpen,
  setLogoKey,
  updateCareersSettings,
  updateDefaultStages,
} from '#/server/db/organizations.ts'
import { setTwoFactorRequired } from '#/server/db/two-factor-policy.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'
import { getEnv } from '#/server/env.ts'

// Changes to the organization, members and invitations go through Better
// Auth's client. Its endpoints check the role, and auth.ts adds validation.

export const getOrganizationSettings = createServerFn()
  .middleware([requireAdmin])
  .handler(async ({ context: { membership, user } }) => ({
    id: membership.orgId,
    name: membership.name,
    slug: membership.slug,
    website: membership.website ?? '',
    isOwner: membership.role === 'owner',
    logoUrl: logoUrl(membership.orgId, membership.logoKey),
    twoFactorRequiredSince: membership.twoFactorRequiredSince,
    /** Only who has it can require it, so that nobody locks themselves out. */
    hasTwoFactor: Boolean(user.twoFactorEnabled),
    careersBase: usualCareersUrl(),
    /** Where the careers page is instead, with a verified domain. */
    careersHostname: await findCareersHostname(membership.slug),
    // What deleting the organization would remove, for owners only.
    ...(membership.role === 'owner' && {
      counts: await countOrganizationData(membership.orgId),
      planToCancel: await runningPlan(membership.orgId),
    }),
  }))

/** The name of the plan someone pays for, or null without one. */
async function runningPlan(orgId: string) {
  const billing = await getBilling(orgId)
  return billing?.hasSubscription ? plans[billing.plan].name : null
}

export const organizationSettingsQuery = queryOptions({
  queryKey: ['organization-settings'],
  queryFn: () => getOrganizationSettings(),
})

export const getCareersSettings = createServerFn()
  .middleware([requireAdmin])
  .handler(async ({ context }) => {
    const organization = (await findOrganization(context.orgId))!
    return {
      slug: organization.slug,
      url: await careersUrl(organization.slug),
      embedScript: embedScriptUrl(),
      jobsFeed: `${getEnv().APP_URL}/api/public/${organization.slug}/jobs.json`,
      boardsFeed: `${getEnv().APP_URL}/api/public/${organization.slug}/jobs.xml`,
      careersIntro: organization.careersIntro,
      brandColor: organization.brandColor,
      privacyPolicyUrl: organization.privacyPolicyUrl ?? '',
      linkedinUrl: organization.linkedinUrl ?? '',
      xUrl: organization.xUrl ?? '',
      instagramUrl: organization.instagramUrl ?? '',
      facebookUrl: organization.facebookUrl ?? '',
      jobBoardEmail: organization.jobBoardEmail ?? '',
      embedOpen: organization.embedOpen,
      // Null when billing is off: SHOW_POWERED_BY decides for the instance.
      branding: await brandingOf(organization),
      // Null when CUSTOM_DOMAINS_ENABLED is off.
      customDomain: await getCustomDomain(organization.id),
      name: organization.name,
      logoUrl: logoUrl(organization.id, organization.logoKey),
      departments: await listOpenDepartments(organization.id),
      locations: await listOpenLocations(organization.id),
      // For the previews.
      jobs: (await listOpenJobs(organization.id)).map(
        ({ title, department, location, workplaceType, employmentType }) => ({
          title,
          department,
          location,
          workplaceType,
          employmentType,
        }),
      ),
    }
  })

async function brandingOf(row: { id: string; hideBranding: boolean }) {
  const billing = await getBilling(row.id)
  return (
    billing && { canHide: billing.canHideBranding, hidden: row.hideBranding }
  )
}

export const careersSettingsQuery = queryOptions({
  queryKey: ['careers-settings'],
  queryFn: () => getCareersSettings(),
})

/** Takes only what changed, so that it leaves alone what someone else saved. */
export const saveCareersSettings = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(careersSettingsSchema.partial())
  .handler(({ data, context }) => updateCareersSettings(context.orgId, data))

/** Where the widget opens a job. Changes widgets that are already on websites. */
export const saveEmbedOpen = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ embedOpen: z.enum(['widget', 'page']) }))
  .handler(({ data, context }) => setEmbedOpen(context.orgId, data.embedOpen))

export const getDefaultStages = createServerFn()
  .middleware([requireAdmin])
  .handler(
    async ({ context }) =>
      (await findOrganization(context.orgId))!.defaultStages,
  )

export const defaultStagesQuery = queryOptions({
  queryKey: ['default-stages'],
  queryFn: () => getDefaultStages(),
})

const defaultStagesChange = z.object({
  stages: defaultStagesSchema,
  original: defaultStagesSchema,
  isUndo: z.boolean().optional(),
})

export const saveDefaultStages = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator((data: z.input<typeof defaultStagesChange>) => {
    // Given the schema itself, Start would answer with all issues as JSON.
    const { data: change, error } = defaultStagesChange.safeParse(data)
    if (error) throw new Error(error.issues[0]!.message)
    return change
  })
  .handler(({ data, context }) =>
    updateDefaultStages(context.orgId, data.stages, data.original, data.isUndo),
  )

export const getTeam = createServerFn()
  .middleware([requireAdmin])
  .handler(async ({ context }) => {
    const [members, invitations] = await Promise.all([
      listMembers(context.orgId),
      listPendingInvitations(context.orgId, context.membership.role),
    ])
    return {
      orgId: context.orgId,
      viewerId: context.user.id,
      viewerRole: context.membership.role,
      members,
      emailIsSetUp: getEnv().EMAIL_DRIVER !== 'console',
      invitations: invitations.map((invitation) => ({
        ...invitation,
        url: `${getEnv().APP_URL}/invite/${invitation.id}`,
      })),
    }
  })

export const teamQuery = queryOptions({
  queryKey: ['team'],
  queryFn: () => getTeam(),
})

/** Whether the working invitation of an address is one that only owners see, and
 * the viewer is none. Also false when the team cannot be loaded. */
export async function isHiddenInvitation(
  queryClient: QueryClient,
  email: string,
) {
  try {
    const team = await queryClient.fetchQuery({
      ...teamQuery,
      // Offline it fails at once, instead of waiting for a connection.
      networkMode: 'always',
    })
    return (
      team.viewerRole !== 'owner' &&
      !team.invitations.some(
        // Better Auth saves addresses in small letters.
        (row) => row.email === email.toLowerCase() && !row.expired,
      )
    )
  } catch {
    return false
  }
}

/** Returns since when it is required now, which someone else can have changed. */
export const saveTwoFactorRequired = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ required: z.boolean() }))
  .handler(({ data: { required }, context: { orgId, user } }) => {
    if (required && !user.twoFactorEnabled) {
      setResponseStatus(403)
      throw new Error('Turn on your own two-factor sign-in first.')
    }
    return setTwoFactorRequired(orgId, user.id, required)
  })

/** Returns the problem with a new address, or null when it is free to use. */
export const checkSlug = createServerFn()
  .middleware([requireUser])
  .validator(z.object({ slug: z.string() }))
  .handler(async ({ data }) => {
    const parsed = slugSchema.safeParse(data.slug)
    if (!parsed.success) {
      return parsed.error.issues[0]?.message ?? 'This address is not valid.'
    }
    return (await isSlugTaken(parsed.data))
      ? 'This address is already taken.'
      : null
  })

const MAX_LOGO_BYTES = 2 * 1024 * 1024

export const uploadLogo = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator((data: FormData) => {
    const file = data.get('logo')
    if (!(file instanceof File)) throw new Error('Choose an image.')
    if (file.size > MAX_LOGO_BYTES) {
      throw new Error('The image must be 2 MB or smaller.')
    }
    return file
  })
  .handler(async ({ data, context: { orgId, membership } }) => {
    const bytes = new Uint8Array(await data.arrayBuffer())
    const image = detectImage(bytes)
    if (!image) throw new Error('Use a PNG or JPEG image.')

    const key = `${orgId}/logo-${crypto.randomUUID()}.${image.extension}`
    await getStorageDriver().put(key, bytes)
    await setLogoKey(orgId, key)
    if (membership.logoKey) await getStorageDriver().delete(membership.logoKey)
  })

export const removeLogo = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .handler(async ({ context: { orgId, membership } }) => {
    await setLogoKey(orgId, null)
    if (membership.logoKey) await getStorageDriver().delete(membership.logoKey)
  })
