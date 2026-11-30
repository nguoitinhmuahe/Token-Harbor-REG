# CONTRACT — read before writing any file

Single Next.js App Router app at the repo root. TypeScript strict. Tailwind v4 utilities.
No `any` unless unavoidable; no TODOs; every file complete and runnable.

## Stack facts

- Next 15 App Router, React 19. Server Components by default; `"use client"` only
  where the file needs state, effects or browser APIs.
- Supabase: browser client (`@supabase/ssr` `createBrowserClient`) in client
  components; user-scoped server client (`createServerClient` + `cookies()`);
  service-role client (`createServiceClient`) ONLY inside `src/app/api/*`.
- Tailwind v4: `@import "tailwindcss"` already in `globals.css`; use token classes
  (`bg-panel`, `text-muted`, `border-line`, `text-mint`, `bg-mint/10`, …).
- Auth session refresh happens in `src/middleware.ts`; never duplicate it.
- Path alias `@/*` → `src/*`.

## Fixed file ownership (do not touch files owned by another stage)

Shared lib is already written — READ it, do not modify:

| File | Exports you must use |
| --- | --- |
| `src/lib/types.ts` | `Profile`, `ApiKey`, `UpstreamKey`, `Order`, `UsageLog`, `RedemptionCode`, `ModelEntry`, `Settings`, `Endpoint`, `UpstreamStatus`, `OrderStatus` |
| `src/lib/env.ts` | `env.publicSiteUrl`, `env.supabaseUrl`, `env.supabaseAnonKey` |
| `src/lib/supabase/client.ts` | `createBrowserClient()` |
| `src/lib/supabase/ssr.ts` | `createSupabaseServer()` (cookies-bound, user session) |
| `src/lib/supabase/server.ts` | `createServiceClient()` |
| `src/lib/auth.ts` | `getSessionProfile()`, `requireUser()`, `requireAdmin()` |
| `src/lib/crypto.ts` | `generateApiKey()`, `sha256Hex(v)`, `maskKey(v)`, `newRedemptionCode()` |
| `src/lib/settings.ts` | `getSettings()`, `saveSettings(patch)` |
| `src/lib/models.ts` | `publicModels()`, `resolveModel(alias)`, `priceFor(charges)` |
| `src/lib/gateway.ts` | `authenticate(req)`, `enforceRpm(...)`, `pickUpstream()`, `markUpstreamFailure(...)`, `recordUsage(...)` |
| `src/lib/webhook.ts` | `notifyAdmin(text, url?)` |
| `src/lib/http.ts` | `jsonError(type, message, status)`, `anthropicError(...)`, `cors()` |
| `src/components/ui/*` | `cn`, `Button`, `Card`, `Input`, `Textarea`, `Select`, `Label`, `Badge`, `Modal`, `Spinner`, `Empty`, `Pager`, `CopyButton`, `Tabs` |
| `src/components/toast.tsx` | `ToastProvider`, `useToast()` |
| `src/components/site-nav.tsx` | public nav (landing/status/shop) |
| `src/components/app-shell.tsx` | dashboard/admin shell (`items`, `children`) |

## Database contract

Tables and columns are exactly as in `supabase/schema.sql`. RPCs:

```
check_key_rpm(p_api_key_id uuid, p_rpm_limit int) -> boolean
deduct_user_credits(p_user_id uuid, p_api_key_id uuid, p_amount bigint) -> bigint
redeem_code_atomic(p_user_id uuid, p_code text) -> bigint      -- raises CODE_NOT_FOUND|CODE_EXPIRED|CODE_EXHAUSTED
approve_order_atomic(p_order_id uuid) -> bigint                 -- raises ORDER_NOT_PENDING
prune_old_usage_logs(p_days int) -> bigint
```

Settings keys: `site_name` (string), `signup_bonus_credits` (number), `pricing`
(`{in_per_mtok,out_per_mtok}` — fallback only), `payment_qr_url` (string),
`payment_instructions` (string), `admin_webhook_url` (string), `models`
(`ModelEntry[]`).

Credits are integers: 1 000 000 credits = $1 of retail value. Charge is
`ceil((price_in × prompt + price_out × completion) / 1e6)`, minimum 1.

## API contract

Gateway routes return CORS headers from `cors()` and answer `OPTIONS` with 204.
OpenAI errors: `{ "error": { "message", "type", "code" } }`.
Anthropic errors: `{ "type": "error", "error": { "type", "message" } }`.

Auth header for gateway: `Authorization: Bearer sk-hub-...` or `x-api-key`.
User-facing routes (`/api/user/*`) authenticate via the Supabase cookie session
and return `{ ok: true, ... }` or `{ ok: false, error }` with a status.
Admin routes require `profiles.role === 'admin'`; 403 otherwise.

Pagination everywhere: `?page=N` (1-based) and `PAGE_SIZE = 20`.

## Design

Dark, dense, OpenRouter-like. Tokens (already in `globals.css`):

- surfaces `bg-ink` (page), `bg-panel`, `bg-panel-2`, borders `border-line`
- text `text-fg`, `text-muted`, `text-dim`
- accents `text-mint` / `bg-mint` (primary), `text-violet` / `bg-violet` (secondary)
- states: `text-ok bg-ok/10`, `text-warn bg-warn/10`, `text-bad bg-bad/10`

Fonts: `font-sans` = Inter, `font-mono` = JetBrains Mono (both loaded in layout).
Rules: 12–14px body, tabular numbers for stats, `rounded-lg`, 1px borders, no
shadows-heavy cards, icon size 16. Mobile-first: grids collapse under `md:`.

## Style rules

- Server components fetch with `createSupabaseServer()` (user data) or
  `createServiceClient()`; never fetch your own API routes from a server component.
- Mutations from client components POST to `src/app/api/*` and then `router.refresh()`.
- Every list has an empty state via `<Empty>`; every fetch shows `<Spinner>`.
- Revalidate public pages: `export const revalidate = 60` on `/`, `/status`.
