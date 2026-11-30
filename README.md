# VxezeRouter

Self-hosted LLM gateway with OpenAI- and Anthropic-compatible wire protocols, a
prepaid credit ledger, per-key rate limits and a pool of upstream keys with
automatic failover. One deployment serves the public landing page, a user
dashboard, an operator console, the model catalog, the billing storefront and
the gateway itself.

- OpenAI clients: change `baseURL` to `https://<your-site>/v1`.
- Anthropic clients and Claude Code: change `ANTHROPIC_BASE_URL` to
  `https://<your-site>`.
- Every request is billed from the caller's prepaid balance. The gateway
  refuses traffic when the balance cannot cover it.

## Architecture

```
                     ┌──────────────────────────────────────────────────┐
                     │            Browser · OpenAI SDK ·                │
                     │            Anthropic SDK · Claude Code           │
                     └──────────────────────┬───────────────────────────┘
                                            │ HTTPS
                     ┌──────────────────────▼───────────────────────────┐
                     │ Next.js App Router on Vercel                     │
                     │                                                  │
                     │  public      /  /status  /shop  /login  /signup  │
                     │  user        /dashboard/{keys,usage,billing,…}   │
                     │  admin       /admin/{upstream,orders,codes,…}    │
                     │  gateway     /api/v1/{chat/completions,messages, │
                     │                       models}                    │
                     │  user API    /api/user/*        (cookie session) │
                     │  admin API   /api/admin/*       (role = admin)   │
                     │  cron        /api/cron/maintenance               │
                     └────────┬─────────────────────────────┬───────────┘
                              │ service-role (server only)  │ Bearer sk-hub-…
                              │                             │ or x-api-key
                     ┌────────▼─────────────┐      ┌────────▼─────────────┐
                     │ Supabase             │      │ Upstream key pool    │
                     │ Postgres + RLS       │      │ OpenAI-compatible    │
                     │ Auth + atomic RPCs   │      │ base URLs, ≤3 tries  │
                     └────────┬─────────────┘      └────────┬─────────────┘
                              │                             │
                     ┌────────▼─────────────────────────────▼───────────┐
                     │ usage_logs → credit deduction → health marking   │
                     │ 30-day retention, pruned daily by the cron job   │
                     └──────────────────────────────────────────────────┘
```

Request lifecycle for a gateway call:

1. `authenticate()` reads the bearer token, SHA-256 hashes it, looks the key up
   with the service client and rejects missing, disabled, banned, unfunded or
   over-quota keys.
2. `enforceRpm()` calls `check_key_rpm()` against the last 60 seconds of
   `usage_logs` for that key.
3. The model alias resolves through the `models` setting to an upstream model.
4. `pickUpstream()` selects the least-recently-used healthy key, skipping ones
   already attempted. 401/402/403/408/429/5xx mark the key and retry, up to 3
   attempts.
5. Tokens are read from the upstream payload (usage fields, otherwise a
   length/4 estimate), priced, and `recordUsage()` inserts the log row and calls
   `deduct_user_credits()` in parallel. Streaming responses are relayed chunk by
   chunk while usage is accumulated.

## Stack

- Next.js 15 App Router, React 19, TypeScript strict, Tailwind v4
- Supabase Postgres, Auth, Row Level Security and atomic PL/pgSQL functions
- Vercel hosting and Cron
- No UI or data library beyond `lucide-react`

## Repository layout

```
src/app/            routes (public, dashboard, admin, api)
src/app/api/v1/     OpenAI + Anthropic gateway
src/components/     shared UI and shells
src/lib/            auth, crypto, gateway, models, settings, Supabase clients
supabase/schema.sql tables, RPCs, triggers, RLS
```

## Setup

### 1. Prerequisites

- Node.js 20 or newer
- A Supabase account (free tier is enough)
- A Vercel account (Hobby is enough)
- `openssl` for secret generation

### 2. Create the Supabase project

1. Open <https://supabase.com/dashboard> and choose **New project**.
2. Pick an organisation, name, region and database password. Store the password
   in your password manager.
3. Wait for provisioning to finish.

### 3. Run the schema

1. In the project, open **SQL Editor → New query**.
2. Paste the entire contents of `supabase/schema.sql` and press **Run**.
3. Confirm output: no errors, and the `settings` table contains seven seeded
   rows (`site_name`, `signup_bonus_credits`, `pricing`, `payment_qr_url`,
   `payment_instructions`, `admin_webhook_url`, `models`).

The schema creates the `on_auth_user_created` trigger. It makes the **first**
profile an `admin` with zero balance; every later signup is a `user` and gets
the `signup_bonus_credits` setting (2,000 by default).

Under **Authentication → Providers → Email**, decide whether **Confirm email**
is required. With confirmation on, users must click the emailed link before
signing in.

Copy from **Project Settings → API**:

- Project URL → `NEXT_PUBLIC_SUPABASE_URL`
- `anon` public key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `service_role` secret (reveal it) → `SUPABASE_SERVICE_ROLE_KEY`

### 4. Environment

```bash
cp .env.example .env.local
openssl rand -hex 32          # paste into CRON_SECRET
```

Fill `.env.local`:

| Variable                        | Required | Purpose                                              |
| ------------------------------- | -------- | ---------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | yes      | Supabase project URL, also sent to the browser       |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes      | Public key; RLS keeps it safe                        |
| `NEXT_PUBLIC_SITE_URL`          | yes      | Absolute origin used in snippets and copy buttons    |
| `SUPABASE_SERVICE_ROLE_KEY`     | yes      | Bypasses RLS; server code only, never expose it      |
| `CRON_SECRET`                   | yes      | Bearer secret for `/api/cron/maintenance`            |
| `ADMIN_WEBHOOK_URL`             | no       | Discord/Telegram/generic webhook for order notices   |
| `UPSTREAM_HOST_ALLOWLIST`       | no       | Comma list of hosts the admin key probe may reach    |

`NEXT_PUBLIC_SITE_URL` is `http://localhost:3000` locally and the production
origin after deploy. It is not read from the request host.

### 5. Install and build locally

```bash
npm install
npm run typecheck
npm run build
npm run dev            # http://localhost:3000
```

`npm run build` must pass before deploying; Vercel runs the same command.

Two offline suites run without Docker or a live Supabase project:

```bash
npm run verify:schema   # applies schema.sql to in-memory Postgres and exercises every RPC, trigger and constraint
npm run e2e             # boots a mock Supabase + fake upstream + real production server; covers auth, failover, streaming, billing, Anthropic translation, RPM, cron
```

Both must be green before a deploy that touches `supabase/schema.sql` or anything under `src/app/api/`.

### 6. Deploy to Vercel

```bash
npm install -g vercel
vercel link
vercel env add NEXT_PUBLIC_SUPABASE_URL production
vercel env add NEXT_PUBLIC_SUPABASE_ANON_KEY production
vercel env add NEXT_PUBLIC_SITE_URL production
vercel env add SUPABASE_SERVICE_ROLE_KEY production
openssl rand -hex 32
vercel env add CRON_SECRET production
vercel env add ADMIN_WEBHOOK_URL production   # optional, can be empty
vercel --prod
```

`NEXT_PUBLIC_SITE_URL` must be the final production origin (for example
`https://hub.example.com`), set before the production build. Add the same
variables to the **Preview** environment if previews need to work.

`vercel.json` schedules `/api/cron/maintenance` at `0 3 * * *`. On a paid plan
Vercel Cron calls the path with `Authorization: Bearer $CRON_SECRET`
automatically once that variable exists. Hobby projects run the schedule as
listed for daily crons. To invoke it by hand:

```bash
curl -s https://<your-site>/api/cron/maintenance \
  -H "Authorization: Bearer $CRON_SECRET"
```

The route returns 401 without the header and 500 if the database ping or the
prune fails.

### 7. Create the first admin

1. Open `https://<your-site>/signup` and register the operator account **before
   anyone else**.
2. The trigger assigns `role = 'admin'`. Visit `/admin` to confirm the console
   loads.
3. Verify in Supabase: `select id, email, role from public.profiles;` shows one
   row with `role = 'admin'`.

If the first account was already created as a user, promote it by hand:

```sql
update public.profiles set role = 'admin' where email = 'operator@example.com';
```

### 8. Import the upstream pool

Upstream keys are the provider credentials the gateway routes to. They can come
from any OpenAI-compatible endpoint.

1. Open `/admin/upstream`.
2. Set **Base URL** (default `https://api.openai.com/v1`). Set **Quota check
   URL** only for providers that expose a balance endpoint; otherwise leave it
   empty and testing sends a 1-token chat completion.
3. Paste one key per line into the import box and submit.
4. Click **Test all**. Results are classified `healthy`, `cooldown`, `exhausted`
   or `invalid`, and persisted.
5. Enable only healthy rows. A request needs at least one active, healthy key or
   it returns `upstream_unavailable`.

Duplicate keys are skipped on import. Large imports are chunked (100 for the
duplicate lookup, 200 per insert).

#### Automatic ingest from the REG bot

Every key `main.py` successfully captures is also pushed straight into the pool,
so the operator never pastes them by hand.

Server side:

```bash
INGEST_SECRET=$(openssl rand -hex 32)   # Vercel env + local .env.local
INGEST_BASE_URL=http://127.0.0.1:20128/v1
```

Bot side (same shell that runs `main.py`):

```bash
export GATEWAY_URL=https://<your-site>
export GATEWAY_INGEST_SECRET=<same secret>
export GATEWAY_UPSTREAM_BASE_URL=http://127.0.0.1:20128/v1   # optional override
```

Ingest is idempotent — keys are matched on `api_key` through a unique index, so a
re-run only refreshes label and base URL and never re-activates a key that was
disabled by hand. A failed push never aborts account creation; it prints
`[GW] … skip: …` instead.

A Vercel deployment cannot reach `127.0.0.1`, so point either variable at a
reachable address of the nine gateway (public host, tunnel, or a VPS IP) when the
bot runs on a different machine than the one serving keys.

#### Keeping the local router reachable (tunnel)

The free path is a cloudflared quick tunnel in front of the router. Quick tunnels
hand out a new hostname on every restart, so the pool has to be re-pointed when
that happens:

```bash
./scripts/upstream-tunnel.sh
```

It starts cloudflared if it is down, waits for the hostname to answer, and — only
when the hostname changed — updates `INGEST_BASE_URL` on Vercel and re-ingests the
keys in `UPSTREAM_API_KEYS` against the new address. Run it after a reboot, and
again if completions start returning `upstream_unavailable`. For a stable
address, replace the quick tunnel with a named cloudflared tunnel or a small VPS.

```bash
# .env.production.local
UPSTREAM_API_KEYS=key-a,key-b   # pool keys re-sent by the script
```

To backfill keys captured before ingest existed:

```bash
python3 scripts/sync-upstreams.py --dry-run          # plan
python3 scripts/sync-upstreams.py --limit 20         # small live batch
python3 scripts/sync-upstreams.py --batch 100        # full backfill
```

It reads `accounts.db` (falls back to `accounts.txt`), uses
`$GATEWAY_URL`/`$GATEWAY_INGEST_SECRET`, and stops with a per-batch summary.
New keys land active and `healthy`-unchecked, exactly like a manual import.

### 9. Configure providers, models and pricing

Create each custom upstream at `/admin/providers`: set its name, slug, base URL,
`bearer` or `x-api-key` authentication, and chat path (normally
`/chat/completions`). Open the provider to bulk-import up to 500 unique keys per
request. Imports accept commas or whitespace, preserve existing key health and
activation state, and attach keys to that provider. Re-importing a key can move
it to another provider, so check any models pinned to that key afterward.

At `/admin/models`, create the public alias customers will send as `model`, set
its upstream model name and token prices, then choose a provider pool. Pin a
single upstream key only when that alias must use that credential. A pinned
key does not fail over to another key; an unavailable pin returns an upstream
error. Without a pin, retries stay within the selected provider's pool.
Disabling a provider prevents its keys from serving requests. An alias without
a provider or pin uses the shared pool.

`GET /v1/models` lists active public aliases. Customers choose one of those
aliases; upstream credentials never belong in customer clients. The provider's
base URL, authentication style and chat path apply to its keys.

The models table is the primary catalog. The old `/admin/settings` `models`
JSON is a compatibility fallback only when the table does not exist yet
(Postgres `42P01` or PostgREST `PGRST205`). An empty table exposes no models;
other read errors fail closed rather than restoring legacy routes. Explicit
public aliases take precedence over legacy ID or upstream-model matches.
A legacy entry looks like this:

```json
{
  "id": "gpt-4o-mini",
  "alias": "gpt-4o-mini",
  "upstream_model": "gpt-4o-mini",
  "name": "GPT-4o mini",
  "context_window": 128000,
  "price_in_per_mtok": 150,
  "price_out_per_mtok": 600,
  "active": true
}
```

- `alias` is what callers send as `model`; it must be unique.
- `upstream_model` is what the provider receives.
- `price_*_per_mtok` is in credits per million tokens.
- `active: false` removes the model from `/v1/models`, the landing page and
  `resolveModel()` without deleting history.

The top-level `pricing` setting is the fallback for models without their own
price. `signup_bonus_credits`, `payment_*` and `admin_webhook_url` are edited on
the same page.

### 10. Shop, wallet and redemption codes

`/admin/products` manages the packs shown in `/shop`: name, category, credits,
VND price, optional list price, features, badge, display order and active state.
Customers spend `wallet_vnd` to buy a pack. The purchase RPC debits the wallet,
adds usage credits and creates an approved wallet order in one transaction.
An insufficient wallet rejects the purchase without changing either balance.

Wallet funds and API usage credits are separate. VND pays for shop packs;
usage credits pay for gateway requests, at 1,000,000 credits = $1. Wallet money
is not itself an API balance and no fixed VND/USD conversion is implied.

Customers redeem codes at `/dashboard/wallet`. In `/admin/codes`, choose
`wallet` to add VND or `credits` to add usage credits directly. Code values use
the selected unit. `/admin/wallet` lets an administrator look up a customer and
apply a signed VND adjustment; large adjustments require confirmation.

Manual payment requests remain at `/dashboard/billing`. Bitcoin funding is
not configured: the wallet page announces it as coming soon and does not offer
a payment address or claim to detect payments.

## API usage

Base URL is `https://<your-site>/v1`. Create a key under **Dashboard → API
Keys**; keys look like `sk-hub-…` and are shown once. Send it as
`Authorization: Bearer …` or `x-api-key`.

### OpenAI — curl

```bash
curl https://<your-site>/v1/chat/completions \
  -H "Authorization: Bearer $VXEZEROUTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-4o-mini",
    "messages": [{ "role": "user", "content": "Hello" }]
  }'
```

Streaming is supported with `"stream": true` and returns
`text/event-stream`.

```bash
curl -N https://<your-site>/v1/chat/completions \
  -H "Authorization: Bearer $VXEZEROUTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-4o-mini","stream":true,"messages":[{"role":"user","content":"Count to 5"}]}'
```

### OpenAI — SDK

```ts
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://<your-site>/v1",
  apiKey: process.env.VXEZEROUTER_KEY,
});

const res = await client.chat.completions.create({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "Hello" }],
});

console.log(res.choices[0]?.message?.content);
```

### Anthropic — curl

Anthropic bodies are translated to the upstream OpenAI shape and the response
is translated back, including text, images, `tool_use` and `tool_result`
blocks.

```bash
curl https://<your-site>/v1/messages \
  -H "x-api-key: $VXEZEROUTER_KEY" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "claude-sonnet-4",
    "max_tokens": 512,
    "messages": [{ "role": "user", "content": "Hello" }]
  }'
```

### Anthropic — SDK

```ts
import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic({
  baseURL: "https://<your-site>",
  apiKey: process.env.VXEZEROUTER_KEY,
});

const msg = await client.messages.create({
  model: "claude-sonnet-4",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Hello" }],
});
```

### Claude Code

```bash
export ANTHROPIC_BASE_URL=https://<your-site>
export ANTHROPIC_AUTH_TOKEN=sk-hub-your-key
export ANTHROPIC_MODEL=claude-sonnet-4
claude
```

### Catalog

```bash
curl https://<your-site>/v1/models \
  -H "Authorization: Bearer $VXEZEROUTER_KEY"
```

`/v1/models` is public and cached for 60 seconds. `OPTIONS` on every gateway
route answers 204 with CORS headers.

### Errors

OpenAI routes return `{ "error": { "message", "type", "code" } }`. Anthropic
routes return `{ "type": "error", "error": { "type", "message" } }`.

| Status | Type                      | Meaning                                        |
| ------ | ------------------------- | ---------------------------------------------- |
| 400    | `invalid_request_error`   | Malformed body or missing field                |
| 401    | `invalid_api_key` / `authentication_error` | Missing, malformed or unknown key |
| 402    | `insufficient_credits`    | Balance is zero                                |
| 402    | `key_quota_exceeded`      | The key reached `quota_limit`                  |
| 403    | `key_disabled` / `account_banned` | Key or account switched off           |
| 404    | `model_not_found`         | Alias is absent or inactive                    |
| 429    | `rate_limit_exceeded`     | Key exceeded its RPM, `Retry-After: 60`        |
| 502    | `upstream_unavailable`    | No healthy key in the pool                     |
| 502    | `upstream_error`          | Every upstream attempt failed                  |

## Credit math

Credits are integers. **1,000,000 credits = $1** of retail value, so one credit
is one micro-dollar. The ledger never holds fractions.

```text
charge = max(1, ceil((price_in_per_mtok × prompt_tokens
                    + price_out_per_mtok × completion_tokens) / 1_000_000))
```

Pricing fields are themselves credits per million tokens, which makes the
division cancel to a plain dollar amount.

Worked examples:

| Tokens (prompt × completion) | Prices (in / out) | Raw            | Charged |
| ---------------------------- | ----------------- | -------------- | ------- |
| 1 × 0                        | 150 / 600         | 0.00015        | 1       |
| 10,000 × 2,000               | 150 / 600         | 2.7            | 3       |
| 1,000,000 × 250,000          | 300 / 1500        | 675            | 675     |

A 2,000-credit signup bonus is $0.002 of credit. A $5 Starter pack is
5,000,000 credits ($5). Prices set at or above 1,000,000 credits per million
tokens mean a 1:1 USD passthrough.

Token counts come from the provider's `usage` block. If the provider omits it,
the gateway estimates `ceil(characters / 4)` per message and per completion.
Failed upstream attempts do not charge; the relay that eventually answers does.
A refund for a bad call is done by an admin on the user page, not in code.

## Free-tier guardrails

The defaults are sized for Supabase Free and Vercel Hobby.

- **Database growth.** `usage_logs` is the only append-heavy table. The daily
  cron calls `prune_old_usage_logs(30)`, keeping 30 days. The three indexes are
  on `(api_key_id, created_at)`, `(created_at)` and `(user_id, created_at)`.
  Expect ~150 bytes per row; 100k requests ≈ 15 MB.
- **Supabase Free** allows 500 MB database, 50k monthly active users, and pauses
  a project after about a week without traffic — the daily cron also serves as
  a keepalive because it touches `settings`.
- **Vercel Hobby** allows daily cron granularity, so the prune runs once a day.
  Gateway routes set `maxDuration = 300`; on Hobby the effective ceiling can be
  lower, so keep `max_tokens` sane and rely on streaming for long output.
- **Upstream cost.** The deployer supplies the keys. Free-tier pools are
  expected to be small: start with the seed `rpm_limit` of 30 per key, raise it
  toward the hard max of 600 only when the provider allows it, and add keys
  rather than raising limits.
- **Runaway users.** Every key has `quota_limit` (credits, nullable) and
  `rpm_limit`; `check_key_rpm` is enforced before the model is even resolved.
  An empty balance returns 402 before a provider call is made.
- **Signup abuse.** `signup_bonus_credits` defaults to 2,000. Lower it to 0 and
  hand out `redemption_codes` if the free tier is being farmed.
- **Bans.** `profiles.is_banned` blocks both the dashboard and the gateway with
  403 `account_banned`.
- **No request bodies are logged.** Only token counts, the model alias, status,
  latency and the two key ids are stored.
- **CORS** is open by design — the gateway is a public API. Auth is the bearer
  key, not the origin.

Hard limits in the schema: `balance_credits >= 0`, `rpm_limit > 0`,
`credits > 0` on codes, orders and prices, and `max_uses > 0`.

## Ops runbook

### Daily

```bash
# cron result (expect ok:true, ping:true, pruned >= 0)
curl -s https://<your-site>/api/cron/maintenance \
  -H "Authorization: Bearer $CRON_SECRET"

# public status snapshot (expect operational:true)
curl -s https://<your-site>/api/status
```

On `/admin/upstream`, confirm no cluster of `invalid` or `exhausted` rows and
that the healthy count covers expected traffic. An `exhausted` key needs a new
provider account; an `invalid` key was revoked. Both are skipped by
`pickUpstream()` until reactivated and retested.

### Approve a top-up

1. `/admin/orders`, filter `pending`.
2. Match the transaction reference against the payment account.
3. **Approve** — `approve_order_atomic()` credits the balance and flips the
   order to `approved` in one transaction. **Reject** leaves the balance alone.
4. Approval and rejection both fire the admin webhook.

Approving an order twice is safe: the second call raises `ORDER_NOT_PENDING`.

### Adjust credits or ban a user

`/admin/users`, then the user row:

- **Adjust credits** with a signed integer. `PATCH /api/admin/users/{id}` with
  `{"action":"credits","amount":1000000}` adds $1; the balance floors at 0.
- **Ban** / **Unban** sets `is_banned`. Bans take effect on the next request;
  in-flight streams finish.

This is the refund path for a bad upstream response or a disputed charge.

### Redeem codes

`/admin/codes` creates `TOPUP-XXXX-XXXX` codes with credits, max uses and an
optional expiry. Codes are redeemed at `/api/user/redeem`; the RPC fails with
`CODE_NOT_FOUND`, `CODE_EXPIRED` or `CODE_EXHAUSTED`, all surfaced verbatim.

### Rotate the upstream pool

1. Import the replacement keys first; duplicates are skipped, so the old and
   new can coexist.
2. Test all and enable the new healthy rows.
3. Disable the old rows (do not delete — `usage_logs.upstream_key_id` keeps its
   history).
4. After 24 hours, delete the disabled rows if desired.

### Kill a model without deleting it

Set `active: false` on its entry in `/admin/settings`. It drops out of the
catalog immediately; callers get 404 `model_not_found`. Streaming in flight is
unaffected.

### Rotate `CRON_SECRET`

```bash
openssl rand -hex 32
vercel env rm CRON_SECRET production
vercel env add CRON_SECRET production   # paste the new value
vercel --prod
```

Do the same for a leaked `SUPABASE_SERVICE_ROLE_KEY`, then regenerate it in
Supabase → Project Settings → API. All server code picks the new value up on
redeploy.

### Deploy and roll back

```bash
vercel --prod
vercel ls                              # find the previous production URL
vercel rollback <previous-deployment-url>
```

The schema is additive and re-runnable (`create … if not exists`,
`create or replace`), so a rollback of code does not need a database rollback.

### Backup

Supabase Free includes daily database backups for seven days
(**Database → Backups**). Take a manual `pg_dump` before any schema edit.

### Incident: upstream outage

- All keys failing → 502 `upstream_error`. Import and test replacement keys.
- Balance gate misfires → inspect `profiles.balance_credits`; credits are only
  integer and can be adjusted on the user page.
- Ban wave → `select email from profiles where is_banned;`, then unban as
  needed.
- Database paused (free tier) → restore it from the Supabase dashboard; the
  next cron run re-prunes.

### Settings verification

```sql
select key, value from public.settings order by key;
```

`signup_bonus_credits`, `pricing` and `models` are the ones that change billing
behaviour. Re-read them after any hand-edited SQL.

## Security model

- RLS is on for every table. Owners read their own rows; admins read all;
  `settings` is world-readable but admin-writable.
- The service-role key exists only in server route handlers. Browser code uses
  the anon key and a cookie session.
- API keys are stored as SHA-256 hashes plus a masked display value; the
  plaintext is returned once at creation.
- The cron route compares secrets with `timingSafeEqual`.
- Admin routes re-check `profiles.role`, not a claim in the JWT.
- Session refresh lives in `src/middleware.ts` only.

## Troubleshooting

| Symptom                                  | Fix                                                        |
| ---------------------------------------- | ---------------------------------------------------------- |
| `Missing environment variable …`         | `.env.local` missing a required var, or Vercel env not set |
| Build fails on `env.ts` access           | `NEXT_PUBLIC_SUPABASE_URL` / `_ANON_KEY` are absent        |
| Login redirects in a loop               | Project URL/anon key point at a different project          |
| First account is not admin               | Someone signed up first; promote with the SQL above        |
| `No upstream provider could serve`       | Pool empty, all keys disabled, or all cooling down         |
| Every request 402                        | Balance is zero or the key hit `quota_limit`               |
| Every request 429                        | `rpm_limit` is too low for the workload                    |
| Cron returns 401                         | `CRON_SECRET` unset or header mismatch                     |
| Emails never arrive                      | Supabase email provider limits; configure SMTP             |
