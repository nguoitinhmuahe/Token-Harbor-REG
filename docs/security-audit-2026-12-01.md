# Security audit — vxezrouter / Token-Harbor

Date: 2026-12-01
Target: local repo `Token-Harbor-REG` (branch `feat/macos-support`, working tree) + live `https://vxezrouter.vercel.app`
Authorization: owner-requested ("try to hack into my web … make a report … send out another wave of agents to fix it")

## How it was run

19 agents across three phases:

- **Recon (10)** — 8 static dimensions (authorization, upstream routing/SSRF, billing/credits, admin+cron+ingest, auth flows, DB/RLS, Python control panel, Python proxy engine) and 2 live black-box sweeps (public API surface, public web pages).
- **Verify (8)** — one adversarial verifier per critical/high finding, instructed to refute, reading the real code and re-probing live where applicable. All 8 verified findings survived; three had their severity revised down.
- **Fix (1)** — a fixer agent applying minimal patches under the rule "no database migrations, no behavior change beyond the patch".

Live probing was read-only and bounded: single target host, ≤40 requests per agent, no signup/orders/login attempts, stop on Cloudflare or 429. Nothing was modified on production. No credential, key or token was printed, copied or committed at any point.

Result: **43 raw findings → 8 high-severity verified → 8 confirmed (0 refuted) → 11 patches applied across two fix waves**, plus 2 open items that need a database migration.

## Confirmed high-severity findings

| # | Severity | Issue | Location | Status |
|---|---|---|---|---|
| 1 | high | Credit balance is never validated against request cost, and the debit floors at zero — a client can spend more than its balance (free usage) | `src/lib/gateway.ts:89`, `supabase/schema.sql:295` | **open — needs migration** |
| 2 | high | SSRF on the serving path: an ingest-supplied `base_url` is fetched with no host policy; `redirect: follow` let a public URL 302 into a blocked host | `src/lib/gateway.ts:335`, `src/app/api/v1/chat/completions/route.ts:206`, `.../messages/route.ts:497` | **fixed** |
| 3 | high | `usage_stats()` is `SECURITY DEFINER`, granted to `authenticated`, and trusts a caller-supplied user id → any signed-in user reads platform-wide or per-user token/credit aggregates | `supabase/schema.sql:461` | **open — needs migration** |
| 4 | high | Control panel (`webui.py`) had no authentication, no CSRF/Origin check, no Content-Type check on any endpoint | `webui.py:854` | **fixed** |
| 5 | high | Full provider secrets returned unmasked by unauthenticated panel GETs | `webui.py:1091` | **fixed (partial — see residuals)** |

### 1. Unbounded spend (F7 / F37) — the most consequential open item

`gateway.ts:89` is the only spend gate, and it only rejects when the balance is already `<= 0`. The per-key `quota_limit` check is `null` by default. Charging happens after the response has been relayed, in `recordUsage` → `deduct_user_credits`, and that function clamps with `greatest(0, balance_credits - p_amount)` — it never raises, never refuses.

Consequences, all confirmed in code:

- A single expensive request is served in full even when the balance cannot cover it, and the balance simply lands on 0.
- Concurrent requests all pass the same `<= 0` pre-flight, so N in-flight requests all get served off one balance; only one of them gets paid for.
- Client `max_tokens` / `max_completion_tokens` are forwarded uncapped (both the OpenAI path and the native-Anthropic path), so request cost is attacker-chosen.

The fix needs a schema change and was deliberately not applied. Minimal correct shape: an atomic reserve-before-serve RPC (debit an estimated cost and refund the difference on settle), or `deduct_user_credits` switched to raise on insufficient funds plus an admission-time affordability check. A code-only pre-check would still be racy.

### 3. `usage_stats` cross-tenant read (F23 / F1 / F8 / F38 / F41 — five dimensions found the same bug)

`public.usage_stats(p_user uuid, p_since timestamptz)` is `SECURITY DEFINER` (so `usage_logs` RLS does not apply) with the single predicate `where (p_user is null or l.user_id = p_user)`. It is granted to `authenticated`, and Supabase exposes every granted function at `POST /rest/v1/rpc/usage_stats`. Any signed-in user can therefore pass `p_user: null` for platform-wide counters (requests, errors, tokens, **credits_charged**, latency) or any other user's UUID.

The dashboard's own call path (`src/app/dashboard/usage/page.tsx:88`) is what the grant was for. Fix inside the function so a non-service caller can never widen `p_user`:

```sql
-- supabase/migrations/<new>_usage_stats_scope.sql
create or replace function public.usage_stats(p_user uuid, p_since timestamptz)
returns table (requests bigint, errors bigint, prompt_tokens bigint,
               completion_tokens bigint, total_tokens bigint,
               credits_charged bigint, avg_latency_ms numeric)
language sql security definer set search_path = public as $$
  select count(*)::bigint,
         count(*) filter (where l.status_code >= 400)::bigint,
         coalesce(sum(l.prompt_tokens), 0)::bigint,
         coalesce(sum(l.completion_tokens), 0)::bigint,
         coalesce(sum(l.total_tokens), 0)::bigint,
         coalesce(sum(l.credits_charged), 0)::bigint,
         coalesce(avg(l.latency_ms), 0)::numeric
    from public.usage_logs l
   where (case when auth.role() = 'service_role'
               then (p_user is null or l.user_id = p_user)   -- status page / cron
               else l.user_id = auth.uid() end)              -- everyone else: own rows only
     and (p_since is null or l.created_at >= p_since);
$$;
```

That is the shape the verifier proposed; it has not been applied or tested. `supabase/schema.sql` and the two `20261130*_usage_stats*.sql` migrations carry the same body and must be updated to match.

## Patches applied to the working tree

Not committed, not deployed. Wave 1 (first fixer) and wave 2 (second fixer) are both listed here.

| Patch | Files | What it does |
|---|---|---|
| Ban enforcement (F2/F18) | `src/app/api/user/keys/route.ts`, `src/app/api/user/keys/[id]/route.ts`, `src/app/api/user/usage/route.ts` | all five handlers now use `getSessionProfile()` and return 403 for a banned profile, matching `orders`/`wallet`; queries key off `session.userId`. Note: the unauthenticated 401 body changed from `"Unauthorized."` / `"Not authenticated"` to `"Sign in required"` (status and shape unchanged) |
| Cron secret compare (F15) | `src/app/api/cron/maintenance/route.ts` | `safeEqual` hashes both sides with SHA-256 before `timingSafeEqual`, so no length-dependent early return remains |
| Webhook SSRF (F14) | `src/app/api/admin/settings/route.ts`, `src/lib/webhook.ts` | `admin_webhook_url` must pass `hostAllowed()` at write time; `notifyAdmin` re-checks protocol + host before fetching |
| Framework disclosure (F39) | `next.config.ts` | `poweredByHeader: false` |
| Login error reflection (F43) | `src/app/auth/auth-form.tsx` | `friendlyError` returns a generic message for anything it does not explicitly map, so `?error=` text can no longer be planted in the alert |
| Shared egress policy | `src/lib/egress.ts` (new) | `hostAllowed()` range-checks IP literals via `net.isIP` (IPv4, IPv4-mapped/compat IPv6, hex forms, link-local `fe80::/10`, `0.0.0.0/8`, multicast) instead of string matching; `fetchUpstream()` re-checks **every** redirect hop with `redirect: "manual"` (≤5 hops) |
| Shared egress policy | `src/lib/egress.ts` (new) | `hostAllowed()` range-checks IP literals via `net.isIP` (IPv4, IPv4-mapped/compat IPv6, hex forms, link-local `fe80::/10`, `0.0.0.0/8`, multicast) instead of string matching; `fetchUpstream()` re-checks **every** redirect hop with `redirect: "manual"` (≤5 hops) |
| SSRF on serving path (F3/F13) | `src/app/api/v1/chat/completions/route.ts`, `.../messages/route.ts` | both routes call `fetchUpstream(...)` instead of raw `fetch` |
| IPv4-mapped bypass (F4) | `src/app/api/admin/upstream-keys/test/route.ts` | local `hostAllowed`/`probeFetch` deleted; probe now uses the shared helper, so `[::ffff:a9fe:a9fe]` is blocked |
| One policy for probes | `src/app/api/admin/providers/[id]/test/route.ts` | `allowedUrl()` delegates the host decision to the shared `hostAllowed()` |
| Storage-time rejection | `src/app/api/ingest/upstreams/route.ts` | `normalizeUrl()` rejects blocked hosts at ingest |
| Panel auth (F26) | `webui.py` | `Handler._allowed()` requires `Host` = `127.0.0.1:PORT` / `localhost:PORT` and, when present, a matching `Origin` (blocks DNS rebinding and cross-site CSRF); POST requires `Content-Type: application/json` |
| Panel secret exposure (F27) | `webui.py` | unused `/api/accounts` route removed, `api_key` dropped from `accounts_rows()`, `proxy_key`/`mail_api` redacted from `Runner.state()["cfg"]` |

Verification run in this session (both waves; each agent's run was repeated by the orchestrator):

- `npm run typecheck` → exit 0, no diagnostics.
- `npm run e2e` → **120 PASS, 0 FAIL** (`ALL PASS`), including the ingest, failover, doubled-path and callback checks.
- `python3 scripts/test_webui_mirror.py` → 2 tests OK; `python3 scripts/test_ckey_proxy.py` → OK; `python3 -m py_compile webui.py` → OK.
- Egress harness against the compiled `egress.ts`: `169.254.169.254`, `[::ffff:a9fe:a9fe]`, `[::ffff:169.254.169.254]`, `[fe80::1]`, `0.0.0.0` → blocked; `127.0.0.1`, `localhost`, `10.0.0.5`, `example.com`, `[::1]` → allowed; a live 302 from an allowed host into `http://169.254.169.254/...` was **refused** (`Upstream host 169.254.169.254 is not allowed.`).

## Known residuals (accepted, not closed)

- **DNS rebinding** — `hostAllowed` does not resolve names. A public hostname that resolves to an internal address still passes. Closing it needs resolve-then-pin.
- **Loopback / RFC1918 stay allowed** by design: `INGEST_BASE_URL` legitimately defaults to `127.0.0.1` and LAN self-host upstreams exist. The reported vector (cloud metadata, link-local) is closed; an ingest-secret holder can still reach hosts on the local network. `UPSTREAM_HOST_ALLOWLIST` narrows egress when set.
- **`/api/keys` still returns each `thk_` token in full** — the panel's key table, copy-all, print and search all read it, so removing it is a coordinated frontend change. The cross-origin browser vector is closed by the Host/Origin guard; a local process can read `tokens.txt` directly anyway.
- **`wallet_vnd` is not in the `profiles_guard_cols` trigger** (`supabase/schema.sql:727`). Table-level `revoke update on public.profiles from anon, authenticated` currently prevents any user write to `profiles` at all, so this is defense-in-depth only — but the trigger should list `wallet_vnd` alongside `balance_credits` before that revoke is ever relaxed.

## All findings (43)

Severity as reported by recon; `†` = severity revised by the verifier (always downward); status reflects this session.

### Authorization / session

| # | Sev | Finding | Location | Status |
|---|---|---|---|---|
| F1 | medium | `usage_stats` RPC readable platform-wide / per-user by any authenticated user | `supabase/schema.sql:461` | open (migration) — duplicate of F23 |
| F2 | low | Banned accounts keep `/api/user/keys*` and `/api/user/usage` | `src/app/api/user/keys/route.ts:38` | **fixed** |
| F17 | medium | Ban flag not enforced on most admin API routes | `src/lib/auth.ts:42` | open |
| F18 | low | Banned users retain keys/usage access | `src/app/api/user/keys/route.ts:34` | **fixed** — duplicate of F2 |
| F19 | low | Auth cookies rely on library defaults (`httpOnly:false`, no `Secure` witness) | `src/lib/supabase/ssr.ts:13` | open |
| F20 | low | No app-level email-verification check; bonus granted at user creation | `src/lib/auth.ts:12` | open |
| F21 / F25 | low | First-ever signup auto-promoted to admin (empty-table bootstrap) | `supabase/schema.sql:179` | by design, documented |
| F22 | low | Account-existence oracle in signup | `src/app/auth/auth-form.tsx:309` | open |

### Upstream routing / SSRF

| # | Sev | Finding | Location | Status |
|---|---|---|---|---|
| F3 | high†→medium | Gateway fetch had no egress policy (ingest-supplied `base_url`) | `src/app/api/v1/chat/completions/route.ts:206` | **fixed** |
| F4 | high†→medium | `[::ffff:a9fe:a9fe]` bypassed the probe's string denylist | `src/app/api/admin/upstream-keys/test/route.ts:70` | **fixed** |
| F5 | medium | Unbounded upstream error body buffered and relayed (memory/DoS) | `src/app/api/v1/chat/completions/route.ts:227` | open |
| F6 | low | Provider probe policy omitted loopback/RFC1918/ULA | `src/app/api/admin/providers/[id]/test/route.ts:20` | fixed (unified policy) |
| F13 | high | Same SSRF as F3, seen from the admin/secret angle; probe routes protected, serving path not | `src/lib/gateway.ts:335` | **fixed** |
| F14 | medium | Stored SSRF via the `admin_webhook_url` setting | `src/app/api/admin/settings/route.ts:154` | **fixed** |
| F16 | low | Probe host policy was an incomplete denylist defaulting open | `src/app/api/admin/upstream-keys/test/route.ts:68` | fixed |

### Billing / credits

| # | Sev | Finding | Location | Status |
|---|---|---|---|---|
| F7 | high | Balance never validated against request cost; debit floors at zero | `src/lib/gateway.ts:89` | **open (migration)** |
| F8 | medium | `usage_stats` leaks billing totals | `supabase/migrations/20261130020000_usage_stats_credits.sql:35` | open — duplicate of F23 |
| F9 | medium | `enforceRpm` fails **open** when the RPM RPC errors | `src/lib/gateway.ts:117` | open |
| F10 | low | Redemption codes lose entropy; redeem endpoint unthrottled | `src/lib/crypto.ts:44` | open |
| F11 | low | Debit failures swallowed → served requests can go unbilled | `src/lib/gateway.ts:293` | open |
| F12 | low | Key quota check is a non-atomic pre-flight read (TOCTOU) | `src/lib/gateway.ts:97` | open |
| F37 | high | Same as F7, from live testing | `src/lib/gateway.ts:89` | **open (migration)** |

### Admin / cron / secrets

| # | Sev | Finding | Location | Status |
|---|---|---|---|---|
| F15 | low | Cron secret comparison returns early → leaks `CRON_SECRET` length | `src/app/api/cron/maintenance/route.ts:14` | **fixed** |

### Database / RLS

| # | Sev | Finding | Location | Status |
|---|---|---|---|---|
| F23 | high | `usage_stats` `SECURITY DEFINER` trusts caller-supplied `p_user` | `supabase/schema.sql:461` | **open (migration)** |
| F24 | low | `profiles_guard_cols` omits `wallet_vnd` | `supabase/schema.sql:734` | open (see residuals) |

### Python control panel

| # | Sev | Finding | Location | Status |
|---|---|---|---|---|
| F26 | high | No auth, CSRF or Origin protection on any panel endpoint | `webui.py:854` | **fixed** |
| F27 | high | Full provider secrets returned unmasked by unauthenticated GETs | `webui.py:1091` | **fixed (partial)** |
| F28 | medium | Gateway leaks chat prompts cross-origin via `Access-Control-Allow-Origin: *` | `gate.py:1640` | open |
| F29 | medium | Path traversal / arbitrary router API call via unvalidated provider id | `webui.py:935` | open |
| F30 | low | Secrets written to the run log in cleartext | `webui.py:249` | open |
| F31 | low | PowerShell command injection via env-provided port | `restart_stack.py:45` | open (Windows-only path) |

### Python proxy engine

| # | Sev | Finding | Location | Status |
|---|---|---|---|---|
| F32 | medium | Provider API keys persisted world-readable and missing from `.gitignore` | `gate.py:985` | open |
| F33 | medium | Unbounded request-body read (memory/thread-exhaustion DoS) | `gate.py:1525` | open |
| F34 | low | TLS verification disabled on outbound public-IP calls | `vpn.py:457` | open |
| F35 | low | Unauthenticated `/front/switch` mutates gateway state | `gate_front.py:388` | open |
| F36 | low | Unauthenticated `/gate/sessions` leaks prompt snippets | `gate.py:1640` | open — duplicate of F28 |

### Live surface (black-box)

| # | Sev | Finding | Status |
|---|---|---|---|
| F39 | low | `X-Powered-By: Next.js` + build id in the 404 body | **fixed** (`poweredByHeader: false`) |
| F40 | low | API-key validity oracle: distinct messages + a 3.7× timing gap (0.36 s vs 1.33 s) | open |
| F42 | low | No `Content-Security-Policy` on any response | open |
| F43 | low | Attacker-supplied `?error=` text reflected into the login alert (phishing/UI spoofing, not XSS — rendered as a React text node) | **fixed** |

Nothing was refuted by the verifiers: all 8 findings selected for verification were confirmed, three with a lower severity (F3, F4: high → medium) because the finding overstated impact.

## Caveats on coverage

- The two live agents probed only what an anonymous client can see, plus the endpoints listed above. They did not authenticate, so per-user authorization behaviour was established from the code, not executed against production.
- The `usage_stats` IDOR was confirmed by reading the function, its grant and the dashboard's call path — it was **not** executed against the live database (no account was created, per the rules).
- The Python findings were judged for reachability from the code: the panel and the proxy engine bind to loopback, so several of them are local-only in the current deployment; the report marks severity on that basis.
- Fixes are in the working tree only. Production still runs the previous deployment.
