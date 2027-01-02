import { createFileRoute } from '@tanstack/react-router'
import { jobFeed } from '#/lib/job-feed.ts'
import { careersUrl } from '#/server/db/custom-domains.ts'
import { listFeedJobs } from '#/server/db/jobs.ts'
import { findOrganizationBySlug } from '#/server/db/organizations.ts'

const anyWebsite = { 'Access-Control-Allow-Origin': '*' }

/** For job boards, which pull it from time to time. */
export const Route = createFileRoute('/api/public/$orgSlug/jobs.xml')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const organization = await findOrganizationBySlug(params.orgSlug)
        if (!organization) {
          return new Response('Not found', { status: 404, headers: anyWebsite })
        }
        const jobs = await listFeedJobs(organization.id)
        const url = await careersUrl(organization.slug)
        return new Response(
          jobFeed(
            {
              name: organization.name,
              url,
              email: organization.jobBoardEmail,
            },
            jobs.map(({ job, slug, ...place }) => ({
              ...job,
              ...place,
              url: `${url}/${slug}`,
            })),
          ),
          {
            headers: {
              ...anyWebsite,
              'Cache-Control': 'public, max-age=300',
              'Content-Type': 'application/xml; charset=utf-8',
            },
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
