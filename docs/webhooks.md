# Webhooks

A form can tell other systems you run when something happens to its responses: that one arrived, was
moved, decided on, assigned, closed, reopened, changed or deleted. Everyday work on responses needs none
of this. It's for connecting something else.

Editors set them up on the form's page, under Webhooks. **What is sent includes the answers.** Only use
addresses you trust.

## What arrives

A `POST` with JSON:

```json
{
  "id": "evt_…",
  "type": "response.status_changed",
  "createdAt": "2026-01-02T03:04:05.000Z",
  "actor": "usr_…",
  "response": { "id": "rsp_…", "formId": "frm_…", "status": "in_review", "data": { "name": "Ada" } }
}
```

- `response` is the same record as in a JSON export, as it was after the change. For `response.deleted` it has
  only `id`, `formId` and `workspaceId`.
- `actor` is a member's user ID, `respondent`, or `system` for what the platform does by itself, such as
  deleting old responses.
- `type` is `response.submitted`, `response.part_submitted`, `response.edited`, `response.status_changed`, `response.decided`,
  `response.decision_undone`, `response.assigned`, `response.closed`, `response.reopened`,
  `response.deleted`, or `ping` for a test.

The headers are `Docket-Event` (the type), `Docket-Delivery` (this delivery's ID) and `Docket-Signature`.

Answer with any 2xx status within 10 seconds, and do slow work afterwards. The same event can arrive more
than once, so remember each `id`. Events can also arrive out of order: compare `createdAt`.

## Checking the signature

`Docket-Signature` is `t=<seconds>,v1=<signature>`. The signature is the HMAC-SHA256, in hex, of the time, a
full stop and the body exactly as it arrived. The key is the whole secret, `whsec_` included. In Node:

```js
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

function genuine(header = "", body, secret) {
  const { t, v1 = "" } = Object.fromEntries(header.split(",").map((part) => part.split("=")));
  if (!(Math.abs(Date.now() / 1000 - t) < 300)) return false; // Old, so perhaps sent again by someone else.
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"));
  const given = Buffer.from(v1);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString("utf8"); // Before parsing it.
  if (!genuine(req.headers["docket-signature"], body, process.env.WEBHOOK_SECRET)) return res.writeHead(400).end();
  const event = JSON.parse(body);
  console.log(event.type, event.response?.id);
  res.writeHead(204).end();
}).listen(8080);
```

## When it doesn't get through

It's tried eight times over a day. If nothing at all got through to that address in that time, the webhook is
turned off, the form's page says so, and whoever made it is emailed if [the platform sends mail](platform-mail.md).
Turn it on again and what was waiting is sent. The page lists every attempt for 30 days, and anything on
it can be sent again.

Deleting or redacting a response takes its answers out of what's kept for that. What already arrived elsewhere
is out of reach.

## For whoever runs the server

The [worker](docker.md) does the sending, so it has to be running, and able to reach the internet. The
web app sends tests, and what's sent again by hand.

Addresses have to use HTTPS, and lead to the public internet. Private networks, this machine and cloud
metadata services are refused each time something is sent, whatever the name says. Set these for the web app and
the worker alike to change that:

| Variable | |
|---|---|
| `WEBHOOK_ALLOWED_HOSTS` | Private places that are fine after all, with commas: host names, addresses or ranges, such as `crm.internal,10.1.0.0/16` |
| `ALLOW_HTTP_WEBHOOKS` | `true` allows `http://` too, for trying things out |
