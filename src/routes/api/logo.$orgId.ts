import { createFileRoute } from '@tanstack/react-router'
import { detectImage } from '#/lib/image-type.ts'
import { isUuid } from '#/lib/schemas.ts'
import { domainCompany } from '#/server/careers-url.ts'
import { findLogoKey } from '#/server/db/organizations.ts'
import { getStorageDriver } from '#/server/drivers/storage/index.ts'

export const Route = createFileRoute('/api/logo/$orgId')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const company = domainCompany.getStore()
        const valid =
          isUuid(params.orgId) && (!company || company.id === params.orgId)
        const key = valid ? await findLogoKey(params.orgId) : null
        const body = key ? await getStorageDriver().get(key) : null
        const type = body && detectImage(body)?.type
        if (!body || !type) return new Response('Not found', { status: 404 })
        return new Response(body, {
          headers: {
            'Content-Type': type,
            // Links carry the key of the current file, see logoUrl().
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        })
      },
    },
  },
})
