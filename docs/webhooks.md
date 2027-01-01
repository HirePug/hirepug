# Webhooks

A webhook tells another tool, such as your HR system or a chat, when something happens in HirePug. HirePug sends a signed request to an address of yours.

## Add a webhook

Owners and admins add one under **Settings > Webhooks**. Enter an address that starts with `https://` and choose the events. HirePug then shows the secret of the webhook, once. Copy it to your tool: it needs the secret to check that a request comes from HirePug. If you lose it, delete the webhook and add it again.

- An organization can have up to 10 webhooks.
- The address needs a valid certificate. If you self-host and your tool has a certificate of your own authority, start HirePug with `NODE_EXTRA_CA_CERTS` set to the file of that authority.
- On HirePug Cloud, the address must be on the public internet. See [Billing](configuration.md#billing).
- **Send test event** sends a `ping`, so you can see that your tool gets it. A company can send 10 in 10 minutes.
- Switching a webhook off or deleting it also drops the events that still wait for it.

## Events

| Type                        | When                                                                                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `application.created`       | Someone applies, or your team adds someone to a job.                                                                                                                         |
| `application.stage_changed` | Someone moves to another stage: by hand, one or several at a time, by "Undo" of a move, or because their stage was deleted. Each person who moves has an event of their own. |
| `application.hired`         | Someone moves to the Hired stage. `application.stage_changed` is sent as well.                                                                                               |
| `application.rejected`      | Someone is rejected.                                                                                                                                                         |
| `ping`                      | You pressed "Send test event". Every webhook gets these, and `data` is empty.                                                                                                |

Withdrawing or restoring an application sends nothing, and neither does the sample job.

## The request

HirePug sends a `POST` with JSON:

```json
{
  "id": "5d0c1c0a-3f0e-4a53-9f0e-0c8a3a4f5b11",
  "type": "application.stage_changed",
  "createdAt": "2026-12-27T09:30:00.000Z",
  "data": {
    "application": {
      "id": "0b7c9a52-8a53-4c55-9a8e-2f1f6f0f7a10",
      "url": "https://hire.example.com/dashboard/applications/0b7c9a52-8a53-4c55-9a8e-2f1f6f0f7a10"
    },
    "candidate": {
      "id": "c1a3f6de-5b0b-4f0e-8a86-5b7a5f0f9c22",
      "name": "Ada Lovelace",
      "email": "ada@example.com"
    },
    "job": {
      "id": "e2b4a7c9-1d2e-4b3f-a5c6-7d8e9f0a1b33",
      "title": "Engineer"
    },
    "stage": {
      "id": "f3c5b8d0-2e3f-4c4a-b6d7-8e9f0a1b2c44",
      "name": "Interview"
    }
  }
}
```

The values are those right after the change, and `stage` is the stage the person is in then.

Deleting a candidate in HirePug drops the events about them that still wait, but not what was already sent. Delete that in your own tool.

## Answers and retries

Answer with any `2xx` status within 10 seconds. Do slow work after you have answered.

Anything else counts as a failure: another status, no answer in time, or a redirect, which HirePug does not follow. It then tries again, after about a minute at first and with growing waits after that, for about 24 hours. After that the event is given up.

- Each attempt goes to the address that the webhook has at that moment.
- Every attempt has the same body and the same `id`. An event can arrive twice, for example when your answer gets lost, so skip an `id` that you have seen.
- Events can arrive in another order than they happened. `createdAt` says when each one did.

## Check the signature

Anyone who knows your address can send something to it, so check each request. It has a header such as this one:

```
HirePug-Signature: t=1798363800,v1=8f2b…
```

`t` is the time of this attempt, in seconds since 1970. `v1` is the HMAC-SHA256 of `<t>.<body>` in hexadecimal. The key is the whole secret, with `whsec_`. Use the body exactly as it arrived, before you read the JSON in it, and refuse a request that is older than 5 minutes: someone may have copied it and sent it again.

In JavaScript:

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

/** `body` is the text of the request, and `header` its HirePug-Signature. */
export function isFromHirePug(body, header, secret) {
  const [, time, signature] =
    /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '') ?? []
  if (!time || Math.abs(Date.now() / 1000 - Number(time)) > 5 * 60) return false
  const expected = createHmac('sha256', secret)
    .update(`${time}.${body}`)
    .digest('hex')
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
}
```
