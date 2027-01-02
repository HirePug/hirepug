# Configuration

HirePug is configured with environment variables. The app checks them when it starts, and refuses to start with a list of problems if any are missing or invalid. An empty value counts as not set.

| Variable                                                                            | Default                 | Purpose                                                                                                                                                           |
| ----------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                      | required                | Postgres connection string. Docker Compose sets it for you.                                                                                                       |
| `AUTH_SECRET`                                                                       | required                | Secret for signing sessions, at least 32 characters. Generate one with `openssl rand -base64 32`.                                                                 |
| `APP_URL`                                                                           | `http://localhost:3000` | Public base URL, used in emails and links.                                                                                                                        |
| `CAREERS_URL`                                                                       | not set                 | Optional separate hostname for careers pages, such as `https://jobs.example.com`. See below.                                                                      |
| `CUSTOM_DOMAINS_ENABLED`                                                            | `false`                 | Careers pages at a domain of the company's own. HirePug then answers 404 on any hostname it does not know. See [custom domains](#custom-domains).                 |
| `CUSTOM_DOMAIN_CNAME_TARGET`                                                        | not set                 | Required with `CUSTOM_DOMAINS_ENABLED`. The hostname that companies point their CNAME record at, such as `sites.example.com`.                                     |
| `DNS_DRIVER`                                                                        | `system`                | `system`: asks the DNS servers of the machine. `fake`: reads `dns.json` in `STORAGE_LOCAL_PATH`, for tests, and only with `APP_URL` on `localhost`.               |
| `SHOW_POWERED_BY`                                                                   | `true`                  | Shows the "Powered by HirePug" link on careers pages.                                                                                                             |
| `PORT`                                                                              | `3000`                  | Port the app listens on. With Docker Compose, the port published on your machine.                                                                                 |
| `WORKER_MODE`                                                                       | `inline`                | `inline`: web and background worker in one process. `off`: web only. `only`: worker only; it answers nothing but `/api/health`.                                   |
| `SIGNUP_MODE`                                                                       | `open`                  | `open`: anyone can create an organization. `single`: only the first user can; everyone else joins by invitation.                                                  |
| `TRUSTED_PROXIES`                                                                   | `1`                     | How many reverse proxies a request passes before it reaches HirePug, from `0` to `10`. See [visitor addresses](#visitor-addresses).                               |
| `CAPTCHA_DRIVER`                                                                    | `none`                  | `none`, or `altcha`: an extra check against spam on the forms for candidates. See [spam](#spam).                                                                  |
| `ALTCHA_HMAC_KEY`                                                                   | not set                 | Required with `altcha`. Secret for signing its challenges, at least 32 characters. Generate one with `openssl rand -base64 32`.                                   |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                          | not set                 | Turns on Google sign-in. Set both or neither.                                                                                                                     |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`                                    | not set                 | Turns on Microsoft sign-in. Set both or neither.                                                                                                                  |
| `STORAGE_DRIVER`                                                                    | `local`                 | Where uploaded files are kept. `local`: on disk. `s3`: any S3-compatible storage.                                                                                 |
| `STORAGE_LOCAL_PATH`                                                                | `/data/uploads`         | Folder for the `local` driver.                                                                                                                                    |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | not set                 | Required with `s3`. See below.                                                                                                                                    |
| `EMAIL_DRIVER`                                                                      | `console`               | `console`: prints emails to the log instead of sending them. `smtp`: sends them through a mail server. `resend`: sends them through [Resend](https://resend.com). |
| `EMAIL_FROM`                                                                        | not set                 | Sender, such as `HirePug <hiring@example.com>`. Required with `smtp` and `resend`.                                                                                |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`                              | not set                 | Mail server. Required with `smtp`. Port 465 uses TLS from the start; other ports upgrade with STARTTLS.                                                           |
| `RESEND_API_KEY`                                                                    | not set                 | Required with `resend`, and with `INBOUND_DOMAIN`. Verify the domain of `EMAIL_FROM` there first.                                                                 |
| `INBOUND_DOMAIN`                                                                    | not set                 | Receives candidates' answers at this domain, such as `reply.example.com`. See [receiving email](#receiving-email).                                                |
| `RESEND_WEBHOOK_SECRET`                                                             | not set                 | Required with `INBOUND_DOMAIN`. Signs the events Resend sends to `{APP_URL}/api/webhooks/resend`. Starts with `whsec_`.                                           |
| `INBOUND_DRIVER`                                                                    | `resend`                | `resend`: gets answers from Resend. `fake`: asks nobody, for tests, and only with `APP_URL` on `localhost`.                                                       |
| `BILLING_ENABLED`                                                                   | `false`                 | Plans, trials and the billing page, for HirePug Cloud. Leave it off to self-host: every feature then works with no limits. See [billing](#billing).               |
| `BILLING_DRIVER`                                                                    | `creem`                 | `creem`: payments through [Creem](https://creem.io). `fake`: charges nobody, for tests, and only with `APP_URL` on `localhost`.                                   |
| `CREEM_API_KEY`                                                                     | not set                 | Required with `creem`. Keys starting with `creem_test_` use Creem's test mode.                                                                                    |
| `CREEM_WEBHOOK_SECRET`                                                              | not set                 | Required with billing on. Signs the events Creem sends to `{APP_URL}/api/webhooks/creem`.                                                                         |
| `CREEM_PRODUCT_{STARTER,GROWTH,SCALE,UNLIMITED}_{MONTHLY,ANNUAL}`                   | not set                 | Required with billing on: the Creem product for each plan, paid monthly or yearly. Eight in all.                                                                  |
| `TRIAL_DAYS`                                                                        | `14`                    | Length of the free trial new organizations get with billing on.                                                                                                   |
| `EMAIL_DAILY_CAP_TRIAL`                                                             | `50`                    | With billing on, how many emails a company on trial can send to candidates per day. See [billing](#billing).                                                      |
| `EMAIL_DAILY_CAP_PAID`                                                              | `500`                   | The same for a company on Starter, Growth or Scale. Unlimited has no limit.                                                                                       |

The example `AUTH_SECRET` in `.env.example` is public. The app accepts it only while `APP_URL` is on `localhost`.

If you set `WORKER_MODE=off`, run at least one other process with `WORKER_MODE=only`, or background jobs will not run: no email is sent, scheduled emails wait until a worker runs again, and jobs stay open after their closing date. With `STORAGE_DRIVER=local`, both need the same folder, because the worker deletes files, and reads those that it sends by email.

## Careers pages on their own hostname

By default, a company's jobs are at `{APP_URL}/jobs/{company}`. With `CAREERS_URL=https://jobs.example.com` they move to `https://jobs.example.com/{company}`, and the old addresses redirect there. That hostname shows careers pages only; the dashboard cannot be reached through it. A company's verified [domain of its own](#custom-domains) comes first: both addresses then redirect to it.

The links with which candidates accept or decline an interview lead to `APP_URL`, so that hostname must be reachable for candidates too.

Point both hostnames at the same app. Your reverse proxy must pass the original `Host` header on.

## Custom domains

With `CUSTOM_DOMAINS_ENABLED=true`, owners and admins can claim a subdomain of their own, such as `jobs.acme.com`, under Settings, Careers page. To prove that it is theirs, they create two DNS records: a CNAME record that points at `CUSTOM_DOMAIN_CNAME_TARGET`, and a TXT record with a code. A bare domain such as `acme.com` is not supported, because it cannot have a CNAME record.

A verified domain shows the company's careers page and its open jobs, with the application form, and nothing else of HirePug. The links that HirePug makes, its emails, the addresses in the job feeds, the sitemap and the canonical tags for search engines use the domain, and the company's old addresses redirect to it. This starts as soon as the domain is verified, so HTTPS for it must already work then.

HirePug does not get certificates for these domains: your reverse proxy does. [Custom domains](custom-domains.md) explains how to set that up.

**With this setting on, HirePug answers only on the hostnames of `APP_URL` and `CAREERS_URL`, and on verified domains.** On any other hostname or IP address it answers 404, except for `/api/health` and the check that the reverse proxy asks.

`CUSTOM_DOMAIN_CNAME_TARGET` is a hostname only, without `https://`, a path or a dot at its end. HirePug looks the records up when someone presses "Check", and every day at 04:00 UTC. It must be able to reach a DNS server. When the records of a verified domain are missing for 7 days, the domain has to be verified again, and the company's owners and admins get an email.

## File storage

With `STORAGE_DRIVER=s3`, set all five `S3_*` variables. The endpoint is the address without the bucket name:

- Cloudflare R2: `https://{account-id}.r2.cloudflarestorage.com`, region `auto`
- Amazon S3: `https://s3.{region}.amazonaws.com`, with the bucket's region

Keep the bucket private. HirePug checks who is asking, then sends the file itself. Changing the driver does not move existing files.

## Visitor addresses

HirePug limits how often one IP address can do these things:

- Apply: five times in ten minutes.
- Have the link to a job emailed, with "Email me this link" on a job page: five times in ten minutes. One email address also gets at most three of these emails in an hour, whoever asks. To count them, HirePug keeps a keyed hash of the address, not the address itself. Once it is an hour old, the next request deletes it.
- Sign in or sign up: three times in ten seconds each.
- Enter a code of [two-factor sign-in](#two-factor-sign-in): three times in ten seconds.
- Ask for a new password or another verification email: three times a minute each.
- Invite teammates: ten times a minute.

Behind a reverse proxy, HirePug reads the visitor's address from the `X-Forwarded-For` header. Anyone can send that header, so HirePug trusts only the entries that your own proxies add at its end. Tell it how many there are with `TRUSTED_PROXIES`:

- `1`: one proxy, such as Caddy, nginx or a hosting platform.
- `2`: two in a row, such as a CDN in front of nginx.
- `0`: none. HirePug uses the address of the connection.

If the number is too low, all visitors share one limit and real candidates may be turned away. If it is too high, visitors can invent an address and avoid the limits.

## Spam

The application form and "Email me this link" have a hidden field that only bots fill in, refuse what is sent within three seconds, and have the limits above. If spam still gets through, set `CAPTCHA_DRIVER=altcha` and `ALTCHA_HMAC_KEY`.

When someone sends one of these forms, their browser then first solves a small puzzle by itself, with [Altcha](https://altcha.org)'s open-source library. That usually takes less than three seconds. There is nothing to see or to do for candidates, but sending thousands of applications becomes slow and expensive.

- Nothing goes to another company. HirePug makes the puzzles and checks the solutions, and its own pages contain the script that solves them.
- Each solution works once, and for a few minutes. HirePug remembers for ten minutes that it was used, and nothing about the visitor with it.
- It needs HTTPS, because browsers offer the cryptography only there. HirePug refuses to start when `APP_URL` or `CAREERS_URL` starts with `http://`, except on `localhost`.
- On a website without HTTPS, the widget cannot solve the puzzle, even when HirePug itself has HTTPS. A job in the widget then shows a link to its own page instead of the application form, and no "Email me this link".

It holds for all companies on the instance.

## Email

With `EMAIL_DRIVER=console` nothing is delivered, so new accounts skip email verification. Owners and admins can copy invitation links from the team page, and password reset links appear in the app's log.

With `smtp` and `resend`, people must verify their email address before they can sign in. Accounts created earlier with `console` get an email to verify their address at their next sign-in. The page does not say so, because that would tell a stranger who has an account. Failed emails are retried for about 15 minutes, and each failure is logged with its error code. After the last attempt, an email to a candidate shows as "Not delivered" on their timeline.

Without `INBOUND_DOMAIN`, HirePug does not receive email. Emails that a team member sends to a candidate then have as `Reply-To` the address of the person chosen under "From", usually the sender, so answers arrive in that person's own inbox. To get them in HirePug instead, see [receiving email](#receiving-email). Interview invitations name the address in `EMAIL_FROM` as the organizer, so some calendars send a note there when someone accepts.

"Email me this link" on a job page sends its email at once, without the queue, so that the visitor's address is not stored. If that fails, the visitor sees it and can try again; HirePug does not retry. With `console` the button is hidden.

Every email that a team member sends to a candidate shows the name of the person it is from, in place of the name in `EMAIL_FROM`. The address stays the one in `EMAIL_FROM`.

Emails to candidates and email templates can have PDF, DOC and DOCX files of up to 10 MB in total. Files grow when they are sent by email, so with `smtp` the mail server must accept messages of about 14 MB.

People who choose one email a day get it at 07:00 UTC.

## Receiving email

With `INBOUND_DOMAIN` set, every email to a candidate has a reply address of its own at that domain, and the answer appears on the application, under Emails. [Resend](https://resend.com) receives the emails, whatever `EMAIL_DRIVER` is.

1. Choose a subdomain that is only for this, such as `reply.example.com`. Never use a domain that already receives email: its mail would go to Resend instead.
2. Add the subdomain in Resend, turn on receiving, and copy the `MX` record that Resend shows to your DNS.
3. In Resend, create a webhook to `{APP_URL}/api/webhooks/resend` with the events `email.received`, `email.bounced`, `email.suppressed` and `email.failed`. Resend must be able to reach that address. Any proxy in between must pass on the `Content-Length` header: without it, the event is refused and the log says `refused an event without a stated size`, with this address.
4. Set `INBOUND_DOMAIN` to the subdomain, `RESEND_WEBHOOK_SECRET` to the webhook's signing secret, and `RESEND_API_KEY` to a key with full access. A key that may only send cannot read received emails.

Received emails count toward Resend's quota like sent ones. Resend's free plan has 100 a day and 3,000 a month for both together.

What to expect:

- Answers are on the application, and no longer in the sender's own inbox.
- HirePug emails whoever wrote to the candidate, the person whose name that email carried, and the job lead, that there is a new answer, for at most 10 answers per application in 24 hours. The email does not say what the answer is, and nobody else gets one.
- Owners, admins, and people who can work with candidates on the job can read them.
- An application stores at most 50 received emails in 24 hours. HirePug drops further ones, with their files, and the application says so for 30 days. An email that someone attaches from "Needs review" is always kept, and counts too.
- PDF, DOC and DOCX files of up to 10 MB are saved with the answer, at most 20 per email. Other files are listed by name as "Not saved", up to 100 per email. If HirePug still cannot get or store a file after its last try, it stores the answer without it and lists the file as "Not fetched".
- An email that answers none of HirePug's, but comes from the address of a candidate, goes to "Needs review". Owners and admins find that list through a link on the Candidates page, which is there while the list is not empty. They attach each email to one of the candidate's applications, or discard it. Nobody is emailed about the list, and it holds at most 20 emails per candidate: further ones are dropped until some are attached or discarded.
- HirePug also drops: emails from an address that is no candidate's, or that is a candidate's in more than one organization, answers to an application that was permanently deleted, automatic replies, and mailing lists. An answer to one in Recently deleted is kept with it, and nobody hears of it. It is there when the candidate is restored.
- If HirePug cannot get an email from Resend, it tries again for about 17 hours. Each failure is in the log.
- An email to a candidate that did not arrive shows "Not delivered". An email that could not even be sent always does. A bounce after that shows only with `EMAIL_DRIVER=resend`, with an API key of the same Resend account as the webhook. With SMTP, the message about a bounce goes to the address in `EMAIL_FROM`.
- Resend keeps its own copy for 30 days, also after the candidate is deleted in HirePug.

## Billing

`BILLING_ENABLED=true` is for HirePug Cloud. Plans are priced by open jobs, never by users, and are listed in `src/server/billing/plans.ts`. A new organization gets a `TRIAL_DAYS` trial with the smallest plan's limit, without a card. A company that chose a plan whose first payment has not arrived has the limits of the trial, and is read-only when the trial ends. When a trial ends without a paid plan, or a canceled subscription runs out, the organization becomes read-only: people can still see, export and delete everything, its job pages stop taking applications, and nothing is deleted. Choosing a plan undoes it, once it is paid for.

This setting also makes people agree to HirePug Cloud's Terms of Service when they create an account. Those terms do not cover your own instance, so keep it off when you self-host.

With billing on, a company can send a limited number of emails to candidates per day: `EMAIL_DAILY_CAP_TRIAL` until a plan is paid for, then `EMAIL_DAILY_CAP_PAID` on Starter, Growth and Scale, and any number on Unlimited. The whole company shares the limit. A day starts at 00:00 UTC, and a new plan counts as soon as it is paid for.

- What counts: emails that someone writes to a candidate or to several (one per person), rejection emails (one per person), the automatic emails of a stage (one per person), and interview invitations, changes and cancellations. An email counts when it is queued, and keeps counting when it fails, is replaced by a newer one, or its candidate is deleted.
- An email that is scheduled for later, such as the automatic email of a stage, counts on the day on which it is to go, from the moment it is scheduled. When it is canceled or moved to another day, or HirePug does not send it, it no longer counts on that day.
- What does not count: the emails that visitors cause, which have the limit below, tests of a template, and emails to the team or about an account.
- Above the limit, HirePug refuses the email and saves nothing, with three exceptions. An email to several candidates goes to as many as the limit allows, and is marked "Not sent: daily limit" for the others. The cancellation of an interview is always sent. Moving candidates to a stage with an automatic email always works. The email goes to as many as the limit allows, and is marked "Not sent: daily limit" for the others.

The emails that visitors cause have a limit of their own with billing on, which is not a setting. These are the confirmation that an applicant gets, "Application received" or the job's own template, and "Email me this link". A company on trial, or whose first payment has not arrived, sends none of them. On every paid plan, Unlimited too, a company sends at most 2,000 in any 24 hours, both kinds together. When a company can send no more:

- An application is received as always, and the team gets its emails. Only the confirmation is missing, and it is not sent later.
- "Email me this link" says that the email could not be sent. For a company that sends none, job pages and the widget do not show it.

To count them, HirePug keeps the company's ID and the time of each for 24 hours, and nothing about the visitor.

With billing on, [webhooks](webhooks.md) are only sent to public addresses. HirePug looks the address up again for each attempt, and refuses one that is, or leads to, a loopback, private, link-local or other address that is not on the public internet. When you self-host with billing off, a webhook can go to any address, such as a tool on your own network.

In Creem, create a product for each plan and way of paying, and a webhook to `{APP_URL}/api/webhooks/creem`. HirePug handles the checkout, subscription and payment events, and ignores events it has seen before. Any proxy in between must pass on the `Content-Length` header: without it, the event is refused and the log says `refused an event without a stated size`, with this address.

An organization has one plan: of the subscriptions it paid for, the one that was created last in Creem. If it pays in two open checkouts, or chooses a new plan while the old one is paused, HirePug cancels every older subscription right away, once the new one is paid for. There is no automatic refund. If the older plan was still running, owners see on the Billing page that it was canceled, or that HirePug is still trying. If Creem does not confirm a cancellation, HirePug logs `could not cancel` with the subscription's ID and answers with an HTTP error, so that Creem sends the event again. Every later event about either plan is another try. If all of them fail, the older plan keeps renewing: cancel the logged subscription in Creem yourself.

HirePug signs the organization's ID in each checkout it creates, because anyone can add metadata to Creem's public payment links. A subscription without that signature belongs to no organization, and HirePug leaves it alone. So sell the plans through HirePug's own Billing page only.

Deleting an organization first cancels its subscription in Creem, right away and without a refund. If Creem does not confirm that, nothing is deleted and the owner can try again.

Someone can still pay in a checkout that was open when the organization was deleted. HirePug therefore keeps the bare ID of each organization deleted with billing on, and nothing else about it. When Creem sends an event for one of the kept IDs, about a subscription to one of the eight plan products, HirePug cancels that subscription right away. All other subscriptions of unknown organizations are left alone.

There is no automatic refund: refund the customer in Creem if they ask for it. If Creem does not confirm the cancellation, HirePug logs the error with the subscription's ID and answers with an HTTP error, so that Creem sends the event again. Creem stops after a few tries. If all of them fail, the plan keeps renewing and the failure is only in the log.

To find those plans, search the log for `of a deleted organization`. Act only on a subscription that has a `could not cancel` line there and no later `canceled` line. First look in Creem whether it is still active, and only then cancel it there yourself. A `canceled` line also appears after an ordinary deletion, so it does not prove that someone paid late.

## Google sign-in

Create an OAuth client of type "Web application" in the Google Cloud console, and add `{APP_URL}/api/auth/callback/google` as an authorized redirect URI.

Google links to an existing HirePug account only if that account's email address was verified. Otherwise the person signs in the way they did before.

## Microsoft sign-in

Register an application in the [Microsoft Entra admin center](https://entra.microsoft.com), for accounts in any organization and personal Microsoft accounts. Add `{APP_URL}/api/auth/callback/microsoft` as a redirect URI of type "Web".

- `MICROSOFT_CLIENT_ID` is the application (client) ID.
- `MICROSOFT_CLIENT_SECRET` is the _value_ of a client secret, not its ID. Replace the secret before it expires, or nobody can sign in with Microsoft.

Under "Token configuration", add the optional claims `email`, `verified_primary_email` and `verified_secondary_email` to the ID token. Without the last two, HirePug does not know whether an address belongs to the person. New people then confirm their address by email, and people who already have an account keep signing in the way they did. When HirePug can send email, the page then does not say whether an address has an account. An email to that address does.

Microsoft is added to an existing HirePug account only if Microsoft confirmed the address and that account's email address was verified. Resetting the password removes Microsoft from the account. If Microsoft confirms the address, the next sign-in adds it again. Otherwise the person signs in with the new password.

## Two-factor sign-in

People can turn on two-factor sign-in on "My profile". Signing in then also asks for a code from an authenticator app, or for one of ten backup codes, whether they use a password, Google or Microsoft. HirePug stores the key and the backup codes encrypted with `AUTH_SECRET`. If you change that secret, every authenticator code and backup code stops working, and you have to turn two-factor sign-in off for each person who uses it, as below.

After ten wrong codes in a row, HirePug accepts no code of that person for 15 minutes.

An owner or admin who uses it can require it for everyone in their organization, under Settings, Organization. Members without it get an email, and have 7 days to set it up. After that they cannot open the organization until they do. Someone who joins later has 7 days from then.

### Turning it off for someone

Someone who lost their phone and has no backup codes cannot sign in, and a new password does not help. Only you can turn it off for them, in the database.

First make sure that it is really them who asks. Whoever knows someone's password, or can read their email, needs only this step to get in. So do not trust an email or a chat message alone: speak to them in person, or call them on a number that you already had.

With Docker Compose, run this in the folder of `docker-compose.yml`, with their email address in the first line:

```bash
docker compose exec -T postgres psql -U hirepug -v ON_ERROR_STOP=1 -v email="person@example.com" <<'SQL'
begin;
update "user" set two_factor_enabled = false where email = lower(:'email');
delete from two_factor where user_id = (select id from "user" where email = lower(:'email'));
delete from session where user_id = (select id from "user" where email = lower(:'email'));
commit;
SQL
```

`UPDATE 1` means that it worked. `UPDATE 0` means that nobody has that address, and nothing was changed. The person is now signed out everywhere, and signs in without a code. Ask them to turn two-factor sign-in on again. In an organization that requires it, they may have to do that before they can open it.

## Deleting candidates

A candidate whom an owner or admin deletes moves to Recently deleted, which has a link on the Candidates page. Everywhere else they are gone at once, also from counts and exports. Emails to them that were scheduled are canceled, and events that still waited for a webhook are not sent. For 30 days, owners and admins can restore them there with everything they had. A background job then deletes them for good, with their files, every night at 03:00 UTC.

When someone asks you to erase their data, delete them, and then choose "Delete permanently" in Recently deleted. That does not wait for the 30 days.

Owners and admins can also have candidates deleted automatically, under Settings, Privacy. They set two periods, in days: one for people who agreed to be kept for future openings, and one for everyone else, including people whom the team added. The same job then moves people whose period has passed to Recently deleted, also when they are in the talent pool, but never someone with an active application. So HirePug keeps them for up to 30 days longer than the period.

The days start at the last contact with a person, which is the latest of these:

- when their last application was closed: rejected, withdrawn or hired
- the last email that was sent to them, also an automatic one. An email that is scheduled, was canceled or failed does not count.
- the last email from them that HirePug kept, also one under "Needs review"
- when they were added to the talent pool, or restored from Recently deleted

People agree with a second box on the apply form, "Keep my details for future openings", which starts unticked. Every company has it, also while automatic deletion is off. Settings, Privacy has its text, and whether people must tick it to apply. HirePug keeps the date when someone last ticked it. Applying again without the tick does not take it back. Forms on which the team adds a candidate do not ask.

Files are removed from the storage shortly after the database entries, and retried for about 17 hours if the storage is down.

Deleting does not reach your backups. Decide how long you keep those, too.
