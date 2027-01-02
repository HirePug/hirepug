import { notFound } from '@tanstack/react-router'
import { createMiddleware, createServerFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'
import { z } from 'zod'
import { requireAdmin, requireAdminEvenIfReadOnly } from '#/lib/middleware.ts'
import * as domains from '#/server/db/custom-domains.ts'
import { getEnv } from '#/server/env.ts'

// The domain itself is a part of `careersSettingsQuery`.

/** There is nothing here while CUSTOM_DOMAINS_ENABLED is off. */
const whenOn = createMiddleware({ type: 'function' }).server(({ next }) => {
  if (!getEnv().CUSTOM_DOMAINS_ENABLED) {
    // Start would answer with 200.
    setResponseStatus(404)
    throw notFound()
  }
  return next()
})

/** Returns what is wrong with the domain, if anything. */
export const addCustomDomain = createServerFn({ method: 'POST' })
  .middleware([whenOn, requireAdmin])
  .validator(z.object({ hostname: z.string().max(2000) }))
  .handler(({ data, context }) =>
    domains.addCustomDomain(context.orgId, context.user.id, data.hostname),
  )

/** Returns what is wrong with its records, and what the check leaves. */
export const checkCustomDomain = createServerFn({ method: 'POST' })
  .middleware([whenOn, requireAdmin])
  .validator(z.object({ id: z.uuid() }))
  .handler(({ data, context }) =>
    domains.checkCustomDomain(context.orgId, context.user.id, data.id),
  )

export const removeCustomDomain = createServerFn({ method: 'POST' })
  .middleware([whenOn, requireAdminEvenIfReadOnly])
  .validator(z.object({ id: z.uuid() }))
  .handler(({ data, context }) =>
    domains.removeCustomDomain(context.orgId, context.user.id, data.id),
  )
