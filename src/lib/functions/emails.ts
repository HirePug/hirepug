import { queryOptions } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { jobsKey } from '#/lib/functions/jobs.ts'
import { keysOf } from '#/lib/jobs.ts'
import {
  emailSchema,
  notificationSettings,
  signatureSchema,
} from '#/lib/email-templates.ts'
import {
  requireAdmin,
  requireAdminEvenIfReadOnly,
  requireMember,
  requireMemberEvenIfReadOnly,
} from '#/lib/middleware.ts'
import { pagePersonSchema, refuseOtherPerson } from '#/lib/page-organization.ts'
import { canManage } from '#/lib/schemas.ts'
import * as applications from '#/server/db/applications.ts'
import { discardEmail as deleteEmail } from '#/server/db/deletion.ts'
import * as emails from '#/server/db/emails.ts'
import { attachEmail as moveEmail } from '#/server/db/inbound.ts'
import { getEnv } from '#/server/env.ts'

/** Everyone can write to candidates, so everyone can read the templates. */
export const listTemplates = createServerFn()
  .middleware([requireMember])
  .handler(async ({ context }) => ({
    templates: await emails.listTemplates(context.orgId),
    emailIsSetUp: getEnv().EMAIL_DRIVER !== 'console',
  }))
export type Template = Awaited<
  ReturnType<typeof listTemplates>
>['templates'][number]

export const templatesQuery = queryOptions({
  queryKey: ['templates'],
  queryFn: () => listTemplates(),
})

/** Adds a template, or changes the one with `templateId`. */
export const saveTemplate = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(
    z.object({
      templateId: z.uuid().optional(),
      // The rules depend on the kind, see `templateSchema`.
      template: z.object({
        name: z.string(),
        subject: z.string(),
        body: z.string(),
      }),
    }),
  )
  .handler(({ data, context }) =>
    emails.saveTemplate(context.orgId, data.templateId, data.template),
  )

export const getTemplateSample = createServerFn()
  .middleware([requireAdmin])
  .handler(({ context }) => emails.findTemplateSample(context.orgId))

export const templateSampleQuery = queryOptions({
  queryKey: ['template-sample'],
  queryFn: () => getTemplateSample(),
})

/** Sends the text in the editor, saved or not, to the person editing it. */
export const sendTemplateTest = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(emailSchema)
  .handler(({ data, context }) =>
    emails.sendTemplateTest(context.orgId, context.user.email, data),
  )

export const deleteTemplate = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ templateId: z.uuid() }))
  .handler(({ data, context }) =>
    emails.deleteTemplate(context.orgId, data.templateId),
  )

export const getNotificationSetting = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) =>
    emails.findNotificationSetting(context.orgId, context.user.id),
  )

export const notificationSettingQuery = queryOptions({
  queryKey: ['notification-setting'],
  queryFn: () => getNotificationSetting(),
})

export const saveNotificationSetting = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .validator(z.object({ setting: z.enum(keysOf(notificationSettings)) }))
  .handler(({ data, context }) =>
    emails.saveNotificationSetting(
      context.orgId,
      context.user.id,
      data.setting,
    ),
  )

/** Of the person who asks, for all their organizations. */
export const getSignature = createServerFn()
  .middleware([requireMemberEvenIfReadOnly])
  .validator(pagePersonSchema)
  .handler(({ data, context }) => {
    refuseOtherPerson(context.user.id, data.personId)
    return emails.findSignature(context.user.id)
  })

export const signatureQuery = (personId: string) =>
  queryOptions({
    queryKey: ['signature', personId],
    queryFn: () => getSignature({ data: { personId } }),
  })

/** Returns the signature as it was saved. */
export const saveSignature = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .validator(signatureSchema.extend(pagePersonSchema.shape))
  .handler(async ({ data: { signature, personId }, context }) => {
    refuseOtherPerson(context.user.id, personId)
    await emails.saveSignature(context.user.id, signature)
    return signature
  })

/** Received emails that belong to no application yet. */
export const getEmailsToReview = createServerFn()
  .middleware([requireMember])
  .handler(({ context: { membership } }) => {
    if (!canManage(membership.role)) throw notFound()
    return applications.getEmailsToReview(membership)
  })
export type EmailToReview = Awaited<
  ReturnType<typeof getEmailsToReview>
>['emails'][number]

export const countEmailsToReview = createServerFn()
  .middleware([requireAdmin])
  .handler(({ context }) =>
    applications.countEmailsToReview(context.membership),
  )

const toReviewKey = [...jobsKey, 'emails-to-review']

export const emailsToReviewCountQuery = queryOptions({
  queryKey: [...toReviewKey, 'count'],
  queryFn: () => countEmailsToReview(),
})

export const emailsToReviewQuery = queryOptions({
  queryKey: toReviewKey,
  queryFn: async ({ client }) => {
    const result = await getEmailsToReview()
    // The link on the Candidates page is right at once on the way back.
    client.setQueryData(emailsToReviewCountQuery.queryKey, result.total)
    return result
  },
})

export const attachEmail = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ emailId: z.uuid(), applicationId: z.uuid() }))
  .handler(({ data, context }) =>
    moveEmail(context.membership, data.emailId, data.applicationId),
  )

export const discardEmail = createServerFn({ method: 'POST' })
  .middleware([requireAdminEvenIfReadOnly])
  .validator(z.object({ emailId: z.uuid() }))
  .handler(({ data, context }) => deleteEmail(context.membership, data.emailId))
