import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, retainSearchParams } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { untilClosed, useAction } from '#/components/actions.tsx'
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

const often = (interval: Interval) =>
  interval === 'annual' ? 'yearly' : 'monthly'

const paid = (interval: Interval) => `paid ${often(interval)}`

/** Such as "$2,490". */
const price = (plan: { monthly: number; annual: number }, interval: Interval) =>
  `$${(interval === 'annual' ? plan.annual : plan.monthly).toLocaleString('en-US')}`

const per = (interval: Interval) =>
  interval === 'annual' ? 'a year' : 'a month'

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

/** The last message that stays, also when the owner leaves this page and comes
 * back. */
let lastMessage: string | number = ''

/** Once the owner goes on, it is answered or no longer true. */
const closeMessage = () => toast.dismiss(lastMessage)

/** Says what the owner would not notice otherwise. */
function sayUntilClosed(kind: 'success' | 'error', text: string) {
  closeMessage()
  // Always a new one: with the same id, it would go away with the old one.
  lastMessage = toast[kind](text, untilClosed)
}

/** Says what goes away by itself. Not beside an older message that stays. */
function sayBriefly(kind: 'success' | 'error', text: string) {
  closeMessage()
  toast[kind](text)
}

/** What a press on a plan asks for, and the running plan that it showed. */
type Choice = {
  plan: Plan
  interval: Interval
  shown: { plan: Plan; interval: Interval } | null
}

/** Keeps its words while the page behind it gets newer data. */
type Question = Choice & { title: string; text: ReactNode; confirm: string }

/** The prices on the page follow the plan until the owner chooses. */
const intervalShown = (
  chosen: Interval | undefined,
  data: { hasSubscription: boolean; interval: Interval },
) => chosen ?? (data.hasSubscription ? data.interval : 'monthly')

const openedWithBack = () =>
  performance
    .getEntriesByType('navigation')
    .some((entry) => 'type' in entry && entry.type === 'back_forward')

/** Goes to the payment site. When something is still being saved, the browser
 * asks first, and `onStay` runs once that is answered: also for who leaves,
 * because the browser does not tell. */
function leaveFor(url: string, onStay: () => void) {
  window.addEventListener(
    'beforeunload',
    (event) => {
      // Timers wait while the browser asks.
      setTimeout(() => {
        if (event.defaultPrevented) onStay()
      })
    },
    { once: true },
  )
  window.location.assign(url)
}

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
  // Stays when it is closed, so that the dialog has its words while it fades out.
  const [question, setQuestion] = useState<Question>()
  const [asking, setAsking] = useState(false)
  // About a plan that may have been paid for already, until that one arrives.
  const asksAgain = asking && question?.shown === null
  useEffect(() => {
    if (!asksAgain || waiting) return
    setAsking(false)
    // The thanks under "Your plan" can be off the screen, and the plan that
    // arrived can be another one than the owner asked for.
    if (data?.status === 'active') {
      const { name } = data.plans.find((plan) => plan.id === data.plan)!
      sayBriefly('success', `Thank you. Your ${name} plan is active.`)
    }
  }, [asksAgain, waiting, data])
  // Gets the focus when the question closes.
  const focusAfter = useRef<HTMLElement>(null)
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

  async function choose({ plan, interval: asked, shown }: Choice) {
    closeMessage()
    setBusy(plan)
    try {
      const { url, found } = await choosePlan({
        data: { plan, interval: asked, shown },
      })
      if (url) {
        leaveFor(url, () => setBusy(undefined))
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
          now && now !== asked
            ? ` Prices are now shown per ${now === 'annual' ? 'year' : 'month'}.`
            : ''
        if (found.status === 'canceled') {
          sayUntilClosed(
            'error',
            `Nothing was changed. Your ${found.name} plan was canceled.${prices}`,
          )
        } else if (shown) {
          sayUntilClosed(
            'error',
            `Nothing was changed. Your plan is now ${found.name}, ${paid(found.interval)}.${prices}`,
          )
        } else if (found.status === 'active') {
          const thanks = `Thank you. Your ${found.name} plan is active.`
          if (prices) sayUntilClosed('success', thanks + prices)
          else sayBriefly('success', thanks)
        } else {
          sayUntilClosed(
            'error',
            `Nothing was changed. The payment for your ${found.name} plan failed. Update your card under Manage subscription.${prices}`,
          )
        }
      } else {
        await act(async () => undefined, 'Your plan was changed.')
        // Of an earlier press, answered while this one was on its way.
        closeMessage()
      }
    } catch (error) {
      sayBriefly('error', errorMessage(error))
    }
    setBusy(undefined)
  }

  function ask(button: HTMLButtonElement, next: Question) {
    closeMessage()
    focusAfter.current = button
    setQuestion(next)
    setAsking(true)
  }

  function confirm() {
    // The dialog can still be clicked while it fades out.
    if (!asking || !question) return
    focusAfter.current = focusAfter.current?.closest('li') ?? null
    void choose(question)
  }

  async function portal({
    currentTarget: button,
  }: MouseEvent<HTMLButtonElement>) {
    closeMessage()
    setBusy('portal')
    try {
      const { url } = await openBillingPortal()
      leaveFor(url, () => {
        flushSync(() => setBusy(undefined))
        // Lost when the button was disabled, unless the owner moved it since.
        if (document.activeElement === document.body)
          button.focus({ preventScroll: true })
      })
    } catch (error) {
      sayBriefly('error', errorMessage(error))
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
            closeMessage()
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
                    {price(plan, interval)}
                    <span className="text-base font-normal text-muted-foreground">
                      {` ${per(interval)}`}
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
                    const button = event.currentTarget
                    const choice = { plan: plan.id, interval, shown: null }
                    if (waiting) {
                      ask(button, {
                        ...choice,
                        title: 'Choose a plan again?',
                        text: late,
                        confirm: 'Continue to checkout',
                      })
                    } else if (data.hasSubscription) {
                      ask(button, {
                        ...choice,
                        shown: { plan: data.plan, interval: data.interval },
                        title: runs
                          ? `Change ${plan.name} from ${often(data.interval)} to ${often(interval)}?`
                          : `Change from ${current.name} to ${plan.name}?`,
                        text: `You now have ${current.name}, ${paid(data.interval)}. You change to ${plan.name}, ${paid(interval)}, for ${price(plan, interval)} ${per(interval)}. The change takes effect right away. If there is more to pay, you are charged now.`,
                        confirm: runs
                          ? `Switch to ${often(interval)}`
                          : 'Change plan',
                      })
                    } else {
                      // Before the button is disabled, which loses the focus.
                      button.closest('li')?.focus({ preventScroll: true })
                      void choose(choice)
                    }
                  }}
                >
                  {isCurrent
                    ? 'Your plan'
                    : runs
                      ? `Switch to ${often(interval)}`
                      : `Choose ${plan.name}`}
                </Button>
              </li>
            )
          })}
        </ul>
      </Section>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            // The owner can have moved it while the dialog faded out.
            if (document.activeElement !== document.body) return
            const place = focusAfter.current
            const target = place?.matches(':disabled')
              ? place.closest('li')
              : place
            target?.focus({ preventScroll: true })
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{question?.title}</AlertDialogTitle>
            <AlertDialogDescription>{question?.text}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter
            // The second click of a double click on a plan can land here.
            onClickCapture={(event) => {
              if (event.detail > 1) event.stopPropagation()
            }}
          >
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirm}>
              {question?.confirm}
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
  const daysLeft = trialDaysLeft === 1 ? '1 day' : `${trialDaysLeft} days`
  // The first payment: once one arrived, there is no trial any more.
  if (status === 'past_due' && trialDaysLeft !== null) {
    return readOnly ? (
      <>
        <strong>Read-only.</strong> Your payment failed. Update your card under
        Manage subscription to make changes and take applications again. Nothing
        has been deleted.
      </>
    ) : (
      <>
        <strong>Payment failed.</strong> Update your card under Manage
        subscription. Until the payment arrives, your trial goes on: {daysLeft}{' '}
        left.
      </>
    )
  }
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
    return <>{daysLeft} left</>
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
