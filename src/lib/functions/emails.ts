import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { keysOf } from '#/lib/jobs.ts'
import {
  emailSchema,
  notificationSettings,
  signatureSchema,
} from '#/lib/email-templates.ts'
import {
  requireAdmin,
  requireMember,
  requireMemberEvenIfReadOnly,
} from '#/lib/middleware.ts'
import { pagePersonSchema, refuseOtherPerson } from '#/lib/page-organization.ts'
import * as emails from '#/server/db/emails.ts'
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
