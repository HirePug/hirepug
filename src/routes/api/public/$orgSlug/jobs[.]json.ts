import { createFileRoute } from '@tanstack/react-router'
import { careersUrl } from '#/server/db/custom-domains.ts'
import { listOpenJobs } from '#/server/db/jobs.ts'
import { findOrganizationBySlug } from '#/server/db/organizations.ts'

const anyWebsite = { 'Access-Control-Allow-Origin': '*' }

/** For companies that build their own list of jobs. */
export const Route = createFileRoute('/api/public/$orgSlug/jobs.json')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const organization = await findOrganizationBySlug(params.orgSlug)
        if (!organization) {
          return Response.json(
            { error: 'Not found' },
            { status: 404, headers: anyWebsite },
          )
        }
        const jobs = await listOpenJobs(organization.id)
        const url = await careersUrl(organization.slug)
        return Response.json(
          {
            jobs: jobs.map(({ slug, updatedAt, ...job }) => ({
              ...job,
              url: `${url}/${slug}`,
            })),
          },
          {
            headers: { ...anyWebsite, 'Cache-Control': 'public, max-age=300' },
          },
        )
      },
      ANY: () =>
        new Response('Method not allowed', {
          status: 405,
          headers: { Allow: 'GET' },
        }),
    },
  },
})
