import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, retainSearchParams } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useAction } from '#/components/actions.tsx'
import { errorMessage } from '#/components/form.tsx'
import { Section } from '#/components/page.tsx'
import { Segmented } from '#/components/segmented.tsx'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog.tsx'
import { Badge } from '#/components/ui/badge.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  billingPageQuery,
  choosePlan,
  openBillingPortal,
} from '#/lib/functions/billing.ts'
import { viewerQuery } from '#/lib/functions/session.ts'
import type { Interval, Plan } from '#/server/billing/plans.ts'

export const Route = createFileRoute('/_app/settings/billing')({
  // After the provider's checkout.
  validateSearch: (search: Record<string, unknown>): { checkout?: 'done' } =>
    search.checkout === 'done' ? { checkout: 'done' } : {},
  // A link to this page, such as the one in the settings menu, does not end the
  // wait for a payment.
  search: { middlewares: [retainSearchParams(['checkout'])] },
  // 404 when billing is off, 403 for anyone but owners.
  loader: ({ context }) =>
    context.queryClient.ensureQueryData(billingPageQuery),
  head: () => ({ meta: [{ title: 'Billing · HirePug' }] }),
  component: Billing,
})

// In a fixed zone, because the server does not know the viewer's.
const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })

const paid = (interval: Interval) =>
  `paid ${interval === 'annual' ? 'yearly' : 'monthly'}`

const jobs = (n: number | null) =>
  n === null ? 'Unlimited open jobs' : `${n} open ${n === 1 ? 'job' : 'jobs'}`

const link = 'font-semibold text-link underline underline-offset-2'
const email = (
  <a href="mailto:mohit@hirepug.com" className={link}>
    mohit@hirepug.com
  </a>
)
const late = (
  <>
    Your payment has not arrived yet. If you completed the checkout, email{' '}
    {email} before you choose a plan again.
  </>
)

/**
 * How long to look for a payment that another plan hides, and to keep owners
 * from paying again.
 */
const LOOK_FOR = 120_000

const thank = (planName: string, prices = '') =>
  toast.success(`Thank you. Your ${planName} plan is active.${prices}`)

/** The prices on the page follow the plan until the owner chooses. */
const intervalShown = (
  chosen: Interval | undefined,
  data: { hasSubscription: boolean; interval: Interval },
) => chosen ?? (data.hasSubscription ? data.interval : 'monthly')

const openedWithBack = () =>
  performance
    .getEntriesByType('navigation')
    .some((entry) => 'type' in entry && entry.type === 'back_forward')

function Billing() {
  const { checkout } = Route.useSearch()
  const [openedAt] = useState(Date.now)
  const { data } = useQuery({
    ...billingPageQuery,
    // The provider tells HirePug about a payment a moment after it happens.
    refetchInterval: (query) =>
      checkout &&
      (!query.state.data?.hasSubscription || Date.now() - openedAt < LOOK_FOR)
        ? 3000
        : false,
  })
  const queryClient = useQueryClient()
  // The bar at the top uses the viewer's copy of the plan, which is older when
  // this page finds a payment.
  useEffect(() => {
    const bar = queryClient.getQueryData(viewerQuery.queryKey)?.billing
    if (
      data &&
      bar &&
      (data.readOnly !== bar.readOnly ||
        data.trialDaysLeft !== bar.trialDaysLeft)
    ) {
      void queryClient.invalidateQueries({ queryKey: viewerQuery.queryKey })
    }
  }, [data, queryClient])
  const [chosen, setChosen] = useState<Interval>()
  // For a press that is being handled, which only knows the choice before it.
  const lastChosen = useRef<Interval>(undefined)
  const [busy, setBusy] = useState<string>()
  const [mayPayAgain, setMayPayAgain] = useState(false)
  useEffect(() => {
    // Back from the checkout, without paying, loads this page again or restores
    // it as it was left: still on its way to the checkout.
    const cameBack = () => {
      setBusy(undefined)
      setMayPayAgain(true)
    }
    if (openedWithBack()) cameBack()
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) cameBack()
    }
    window.addEventListener('pageshow', onPageShow)
    const timer = setTimeout(() => setMayPayAgain(true), LOOK_FOR)
    return () => {
      window.removeEventListener('pageshow', onPageShow)
      clearTimeout(timer)
    }
  }, [])
  // A plan that ends while the page is open is not one that is still awaited.
  const [arrived, setArrived] = useState(false)
  if (data?.hasSubscription && !arrived) setArrived(true)
  const waiting = checkout === 'done' && !arrived
  // The plan to confirm, because it may have been paid for already.
  const [asking, setAsking] = useState<Plan>()
  useEffect(() => {
    if (!asking || waiting) return
    setAsking(undefined)
    // The thanks under "Your plan" can be off the screen, and the plan that
    // arrived can be another one than the owner asked for.
    if (data?.status === 'active') {
      thank(data.plans.find((plan) => plan.id === data.plan)!.name)
    }
  }, [asking, waiting, data])
  const pressed = useRef<HTMLButtonElement>(null)
  const act = useAction(billingPageQuery.queryKey)
  // "Your plan" gets higher or lower when a plan appears. The browser can keep
  // the settings menu in place instead of the cards beside it.
  const cards = useRef<HTMLUListElement>(null)
  // Renders this page together with the bar at the top, which moves the cards too.
  useQuery({ ...viewerQuery, enabled: false })
  const topBefore = cards.current?.getBoundingClientRect().top
  useLayoutEffect(() => {
    if (!cards.current || topBefore === undefined) return
    if (window.scrollY === 0 || topBefore >= window.innerHeight) return
    const moved = cards.current.getBoundingClientRect().top - topBefore
    if (moved) window.scrollBy({ top: moved, behavior: 'instant' })
  })
  if (!data) return null

  const interval = intervalShown(chosen, data)
  const current = data.plans.find((plan) => plan.id === data.plan)!

  async function choose(
    planId: Plan,
    shown: { plan: Plan; interval: Interval } | null,
  ) {
    setBusy(planId)
    try {
      const { url, found } = await choosePlan({
        data: { plan: planId, interval, shown },
      })
      if (url) {
        window.location.assign(url)
        return
      }
      if (found) {
        // Reload first, so the message never appears next to outdated data.
        await queryClient.invalidateQueries({
          queryKey: billingPageQuery.queryKey,
        })
        // For the bar at the top, also when the owner has left this page.
        void queryClient.invalidateQueries({ queryKey: viewerQuery.queryKey })
        // The next press can buy at these prices, under the same words.
        const reloaded = queryClient.getQueryData(billingPageQuery.queryKey)
        const now = reloaded && intervalShown(lastChosen.current, reloaded)
        const prices =
          now && now !== interval
            ? ` Prices are now shown per ${now === 'annual' ? 'year' : 'month'}.`
            : ''
        if (shown) {
          toast.error(
            `Nothing was changed. Your plan is now ${found.name}, ${paid(found.interval)}.${prices}`,
          )
        } else if (found.status === 'active') thank(found.name, prices)
        else {
          toast.error(
            `Nothing was changed. The payment for your ${found.name} plan failed. Update your card under Manage subscription.${prices}`,
          )
        }
      } else await act(async () => undefined, 'Your plan was changed.')
    } catch (error) {
      toast.error(errorMessage(error))
    }
    setBusy(undefined)
  }

  async function portal() {
    setBusy('portal')
    try {
      window.location.assign((await openBillingPortal()).url)
    } catch (error) {
      toast.error(errorMessage(error))
      setBusy(undefined)
    }
  }

  return (
    <>
      <Section
        title="Your plan"
        description="Plans are priced by open jobs. Everyone on your team is free on every plan."
        action={
          data.canOpenPortal && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== undefined}
              onClick={portal}
            >
              Manage subscription
            </Button>
          )
        }
      >
        {/* Always there, so that screen readers announce what appears in it. */}
        <div role="status" className="grid gap-3 empty:-mb-5">
          {waiting && (
            <p className="font-semibold">
              {mayPayAgain
                ? late
                : 'Thank you. Your plan appears here as soon as the payment is confirmed. You do not need to choose a plan again.'}
            </p>
          )}
          {checkout && data.status === 'active' && (
            <p className="font-semibold">Thank you. Your plan is active.</p>
          )}
          {data.replacedPlans.map((plan, index) => (
            <ReplacedPlan
              key={index}
              {...plan}
              currentRuns={data.status === 'active'}
            />
          ))}
        </div>
        <dl className="grid gap-x-8 gap-y-3 text-[17px] sm:grid-cols-[auto_1fr]">
          <dt className="text-muted-foreground">Plan</dt>
          <dd className="font-semibold">
            {data.status === 'trialing'
              ? `Trial (${current.name})`
              : `${current.name}, ${paid(data.interval)}`}
          </dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd>
            <PlanStatus {...data} waiting={waiting} />
          </dd>
          <dt className="text-muted-foreground">Open jobs</dt>
          <dd>
            {data.openJobLimit === null
              ? `${data.openJobs}, no limit`
              : `${data.openJobs} of ${data.openJobLimit}`}
          </dd>
        </dl>
      </Section>
      <Section
        title="Plans"
        description="A year costs ten months. Change or cancel at any time."
      >
        <Segmented
          label="How to pay"
          // Two rows on a narrow phone.
          className="flex-wrap self-start"
          value={interval}
          onChange={(next) => {
            lastChosen.current = next
            setChosen(next)
          }}
          options={[
            { value: 'monthly', label: 'Monthly' },
            { value: 'annual', label: 'Yearly: 2 months free' },
          ]}
        />
        <ul ref={cards} className="grid gap-4 sm:grid-cols-2">
          {data.plans.map((plan) => {
            const runs = data.hasSubscription && plan.id === data.plan
            const isCurrent = runs && interval === data.interval
            return (
              <li
                key={plan.id}
                aria-label={plan.name}
                // Takes the focus when its button is disabled.
                tabIndex={-1}
                className="flex flex-col gap-4 rounded-2xl border border-border p-5"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-bold">{plan.name}</h3>
                    {runs && !isCurrent && <Badge>Your plan</Badge>}
                  </div>
                  <p className="text-2xl font-bold">
                    $
                    {(interval === 'annual'
                      ? plan.annual
                      : plan.monthly
                    ).toLocaleString('en-US')}
                    <span className="text-base font-normal text-muted-foreground">
                      {interval === 'annual' ? ' a year' : ' a month'}
                    </span>
                  </p>
                </div>
                <ul className="grid flex-1 gap-1 text-[15px]">
                  <li>{jobs(plan.openJobs)}</li>
                  <li>Unlimited team members</li>
                  <li>
                    {plan.canHideBranding
                      ? 'Can hide "Powered by HirePug"'
                      : 'Shows "Powered by HirePug"'}
                  </li>
                </ul>
                <Button
                  variant={isCurrent ? 'outline' : 'default'}
                  disabled={
                    isCurrent || busy !== undefined || (waiting && !mayPayAgain)
                  }
                  onClick={(event) => {
                    if (waiting) {
                      pressed.current = event.currentTarget
                      setAsking(plan.id)
                    } else {
                      // Before the button is disabled, which loses the focus.
                      event.currentTarget
                        .closest('li')
                        ?.focus({ preventScroll: true })
                      void choose(
                        plan.id,
                        data.hasSubscription
                          ? { plan: data.plan, interval: data.interval }
                          : null,
                      )
                    }
                  }}
                >
                  {isCurrent
                    ? 'Your plan'
                    : runs
                      ? `Switch to ${interval === 'annual' ? 'yearly' : 'monthly'}`
                      : `Choose ${plan.name}`}
                </Button>
              </li>
            )
          })}
        </ul>
      </Section>
      <AlertDialog
        open={asking !== undefined}
        onOpenChange={() => setAsking(undefined)}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            const button = pressed.current
            if (button?.disabled) {
              button.closest('li')?.focus({ preventScroll: true })
            } else button?.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Choose a plan again?</AlertDialogTitle>
            <AlertDialogDescription>{late}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            {/* Can still be clicked while the dialog fades out. */}
            <AlertDialogAction onClick={() => asking && choose(asking, null)}>
              Continue to checkout
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** A plan that was paid for next to the one that stays. */
function ReplacedPlan({
  name,
  interval,
  canceledAt,
  currentRuns,
}: {
  name: string
  interval: Interval
  canceledAt: string | null
  currentRuns: boolean
}) {
  const keepsRunning = currentRuns && 'Your current plan keeps running. '
  return (
    <p className="rounded-2xl bg-tint px-4 py-3">
      <strong>You paid for more than one plan.</strong>{' '}
      {canceledAt ? (
        <>
          We canceled {name}, {paid(interval)}, on {day(canceledAt)}.{' '}
          {keepsRunning}The plan we canceled is not refunded automatically. Our{' '}
          <a
            href="https://hirepug.com/terms"
            target="_blank"
            rel="noopener"
            className={link}
          >
            Terms of Service
          </a>{' '}
          say how much you can get back. To ask for it, email {email}.
        </>
      ) : (
        <>
          We are still canceling {name}, {paid(interval)}, so it may renew.{' '}
          {keepsRunning}If this message is still here tomorrow, email {email}.
        </>
      )}
    </p>
  )
}

function PlanStatus({
  status,
  trialDaysLeft,
  readOnly,
  currentPeriodEnd,
  waiting,
}: {
  status: 'trialing' | 'active' | 'past_due' | 'canceled'
  trialDaysLeft: number | null
  readOnly: boolean
  currentPeriodEnd: string | null
  waiting: boolean
}) {
  if (readOnly) {
    return (
      <>
        <strong>Read-only.</strong>{' '}
        {!waiting &&
          'Choose a plan to make changes and take applications again. '}
        Nothing has been deleted.
      </>
    )
  }
  if (status === 'trialing') {
    return <>{trialDaysLeft === 1 ? '1 day' : `${trialDaysLeft} days`} left</>
  }
  if (status === 'past_due') {
    return (
      <>
        <strong>Payment failed.</strong> Update your card under Manage
        subscription.
      </>
    )
  }
  if (status === 'canceled') {
    return (
      <>
        Canceled{currentPeriodEnd && `, works until ${day(currentPeriodEnd)}`}
      </>
    )
  }
  return <>Active{currentPeriodEnd && `, renews ${day(currentPeriodEnd)}`}</>
}
