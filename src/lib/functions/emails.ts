import { queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { notFound } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PAGE_SIZE, attachmentSchema } from '#/lib/application.ts'
import { fetchWholeAnswer, readForm, toForm } from '#/lib/form-data.ts'
import { jobsKey } from '#/lib/functions/jobs.ts'
import {
  emailSchema,
  notificationSettingsSchema,
  requestIdSchema,
  signatureSchema,
} from '#/lib/email-templates.ts'
import {
  requireAdmin,
  requireAdminEvenIfReadOnly,
  requireMember,
  requireMemberEvenIfReadOnly,
} from '#/lib/middleware.ts'
import { canManage } from '#/lib/schemas.ts'
import * as applications from '#/server/db/applications.ts'
import { findEmailsLeft } from '#/server/db/billing.ts'
import { discardEmail as deleteEmail } from '#/server/db/deletion.ts'
import * as emails from '#/server/db/emails.ts'
import { attachEmail as moveEmail } from '#/server/db/inbound.ts'
import { withUploads } from '#/server/email-files.ts'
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

/** Ends after 2 seconds, but never on the server, whose pages are complete. */
export const longEnough = () =>
  new Promise<void>((resolve) => {
    if (typeof document !== 'undefined') setTimeout(resolve, 2000)
  })

/** Loads whether email is set up, for a page that opens. Never fails: without it,
 * the page still works. Only the first time, or the next page would wait while
 * this one tries again. An answer that takes too long still shows when it comes. */
export const askIfEmailIsSetUp = (queryClient: QueryClient) =>
  queryClient.getQueryState(templatesQuery.queryKey)
    ? undefined
    : Promise.race([queryClient.prefetchQuery(templatesQuery), longEnough()])

const filesSchema = z.array(attachmentSchema)

const savedTemplateSchema = z.object({
  templateId: z.uuid().optional(),
  // The rules depend on the kind, see `templateSchema`.
  template: z.object({
    name: z.string(),
    subject: z.string(),
    body: z.string(),
  }),
  files: filesSchema,
})

const saveWithForm = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator((form: unknown) => savedTemplateSchema.parse(readForm(form)))
  .handler(({ data, context: { membership } }) =>
    withUploads(membership, data.files, (files) =>
      emails.saveTemplate(
        membership.orgId,
        data.templateId,
        data.template,
        files,
      ),
    ),
  )

/** Adds a template, or changes the one with `templateId`. */
export const saveTemplate = async ({
  data,
}: {
  data: z.input<typeof savedTemplateSchema>
}) => saveWithForm({ data: await toForm(data) })

export const getTemplateSample = createServerFn()
  .middleware([requireAdmin])
  .handler(({ context }) => emails.findTemplateSample(context.orgId))

export const templateSampleQuery = queryOptions({
  queryKey: ['template-sample'],
  queryFn: () => getTemplateSample(),
})

const testSchema = emailSchema.extend({ files: filesSchema })

const testWithForm = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator((form: unknown) => testSchema.parse(readForm(form)))
  .handler(({ data, context: { membership, user } }) =>
    withUploads(membership, data.files, (files) =>
      emails.sendTemplateTest(membership.orgId, user.email, { ...data, files }),
    ),
  )

/** Sends what is in the editor, saved or not, to the person editing it. */
export const sendTemplateTest = async ({
  data,
}: {
  data: z.input<typeof testSchema>
}) => testWithForm({ data: await toForm(data) })

const bulkSchema = emailSchema.extend({
  applicationIds: z.array(z.uuid()).min(1).max(PAGE_SIZE),
  requestId: requestIdSchema,
  files: filesSchema,
})

const sendBulkWithForm = createServerFn({ method: 'POST' })
  .middleware([requireMember])
  .validator((form: unknown) => bulkSchema.parse(readForm(form)))
  .handler(
    ({
      data: { applicationIds, requestId, files: attached, ...text },
      context: { membership },
    }) =>
      withUploads(membership, attached, (files) =>
        emails.sendBulkEmail(
          membership,
          applicationIds,
          { ...text, files },
          requestId,
        ),
      ),
  )

/** Writes to several candidates. The first of them get it when the daily limit
 * has too few places left. */
export const sendBulkEmail = async ({
  data,
}: {
  data: z.input<typeof bulkSchema>
}) => sendBulkWithForm({ data: await toForm(data), fetch: fetchWholeAnswer })

export const getEmailsLeft = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) => findEmailsLeft(context.orgId))

/** To candidates, today. Null: there is no limit. */
export const emailsLeftQuery = queryOptions({
  queryKey: [...jobsKey, 'emails-left'],
  queryFn: () => getEmailsLeft(),
})

export const deleteTemplate = createServerFn({ method: 'POST' })
  .middleware([requireAdmin])
  .validator(z.object({ templateId: z.uuid() }))
  .handler(({ data, context }) =>
    emails.deleteTemplate(context.orgId, data.templateId),
  )

export const getNotificationSettings = createServerFn()
  .middleware([requireMember])
  .handler(({ context }) =>
    emails.findNotificationSettings(context.orgId, context.user.id),
  )

export const notificationSettingsQuery = queryOptions({
  queryKey: ['notification-settings'],
  queryFn: () => getNotificationSettings(),
})

/** Saves only what is in it, so that it undoes nothing else. */
export const saveNotificationSettings = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .validator(notificationSettingsSchema.partial())
  .handler(({ data, context }) =>
    emails.saveNotificationSettings(context.orgId, context.user.id, data),
  )

/** Of the person who asks, for all their organizations. */
export const getSignature = createServerFn()
  .middleware([requireMemberEvenIfReadOnly])
  .handler(({ context }) => emails.findSignature(context.user.id))

export const signatureQuery = queryOptions({
  queryKey: ['signature'],
  queryFn: () => getSignature(),
})

/** Returns the signature as it was saved. */
export const saveSignature = createServerFn({ method: 'POST' })
  .middleware([requireMemberEvenIfReadOnly])
  .validator(signatureSchema)
  .handler(async ({ data: { signature }, context }) => {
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
