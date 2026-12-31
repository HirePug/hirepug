import {
  inferOrgAdditionalFields,
  organizationClient,
  twoFactorClient,
} from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'
import { pageOwnerHeaders } from '#/lib/page-organization.ts'

export const authClient = createAuthClient({
  fetchOptions: {
    onRequest: ({ headers }) => {
      for (const [name, value] of Object.entries(pageOwnerHeaders()))
        headers.set(name, value)
    },
  },
  plugins: [
    twoFactorClient(),
    organizationClient({
      schema: inferOrgAdditionalFields({
        organization: {
          additionalFields: { website: { type: 'string', required: false } },
        },
        invitation: {
          additionalFields: {
            jobId: { type: 'string', required: false },
            jobRole: { type: 'string', required: false },
          },
        },
      }),
    }),
  ],
})
