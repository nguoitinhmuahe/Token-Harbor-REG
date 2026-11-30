// Executes supabase/schema.sql against an in-memory Postgres (PGlite) with the
// Supabase auth/role stubs, then exercises every RPC and RLS-relevant trigger.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const schema = readFileSync("supabase/schema.sql", "utf8");

const db = new PGlite();
const fail = [];
const check = (name, cond) => {
  if (!cond) fail.push(name);
  console.log(`${cond ? "PASS" : "FAIL"} ${name}`);
};

// --- Supabase stubs ------------------------------------------------------
await db.exec(`
  create schema if not exists auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text);
  create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
  end $$;
`);

// --- schema --------------------------------------------------------------
try {
  await db.exec(schema);
  check("schema applies", true);
} catch (e) {
  check(`schema applies (${e.message})`, false);
  process.exit(1);
}

const applyTwice = await db.exec(schema).then(() => true, () => false);
check("schema re-runs idempotently", applyTwice);

// --- signup trigger ------------------------------------------------------
const { rows: firstUser } = await db.query(
  "insert into auth.users (email) values ('first@example.com') returning id",
);
const firstId = firstUser[0].id;
await db.query("insert into auth.users (email) values ('second@example.com')");
const { rows: profiles } = await db.query(
  "select id, role, balance_credits from public.profiles order by created_at",
);
check("trigger creates a profile", profiles.length === 2);
check("first user is admin", profiles[0].role === "admin");
check("second user is not admin", profiles[1].role === "user");
check(
  "signup bonus applied to second user",
  Number(profiles[1].balance_credits) === 2000,
);

// --- keys + rpm ----------------------------------------------------------
const secondId = profiles[1].id;
const { rows: keyRow } = await db.query(
  `insert into public.api_keys (user_id, name, key_hash, key_display)
   values ($1, 'k', 'hash1', 'sk-hub-aaaa…bbbb') returning id`,
  [secondId],
);
const keyId = keyRow[0].id;

const rpm = (limit) =>
  db.query("select public.check_key_rpm($1, $2) as ok", [keyId, limit]);
check("rpm allows under limit", (await rpm(3)).rows[0].ok === true);
check("rpm reserves second admission", (await rpm(3)).rows[0].ok === true);
check("rpm reserves third admission", (await rpm(3)).rows[0].ok === true);
check("rpm blocks before any usage completes", (await rpm(3)).rows[0].ok === false);
await db.query(
  `insert into public.usage_logs (user_id, api_key_id, endpoint, model, total_tokens)
   values ($1, $2, 'openai', 'm', 1), ($1, $2, 'openai', 'm', 1), ($1, $2, 'openai', 'm', 1)`,
  [secondId, keyId],
);
check("rpm blocks at limit", (await rpm(3)).rows[0].ok === false);
await db.query(
  "update public.usage_logs set created_at = now() - interval '2 minutes'",
);
check("aging completed logs does not reset admissions", (await rpm(3)).rows[0].ok === false);
await db.query(
  "update public.api_key_rpm_admissions set admitted_at = array[now() - interval '61 seconds'] where api_key_id = $1",
  [keyId],
);
check("rpm expires old admissions", (await rpm(3)).rows[0].ok === true);

// --- deduct --------------------------------------------------------------
const { rows: afterDeduct } = await db.query(
  "select public.deduct_user_credits($1, $2, 1500) as balance",
  [secondId, keyId],
);
check("deduct subtracts", Number(afterDeduct[0].balance) === 500);
const { rows: keyAfter } = await db.query(
  "select credits_used, last_used_at from public.api_keys where id = $1",
  [keyId],
);
check("deduct bumps credits_used", Number(keyAfter[0].credits_used) === 1500);
check("deduct bumps last_used_at", keyAfter[0].last_used_at !== null);
const { rows: floored } = await db.query(
  "select public.deduct_user_credits($1, $2, 999999) as balance",
  [secondId, keyId],
);
check("deduct floors at zero", Number(floored[0].balance) === 0);

// --- upstream bump -------------------------------------------------------
const { rows: up } = await db.query(
  "insert into public.upstream_keys (label, api_key) values ('u', 'sk-up') returning id",
);
await db.query("select public.bump_upstream_req($1)", [up[0].id]);
const { rows: upAfter } = await db.query(
  "select req_used, last_used_at from public.upstream_keys where id = $1",
  [up[0].id],
);
check("bump increments req_used", Number(upAfter[0].req_used) === 1);
check("bump sets last_used_at", upAfter[0].last_used_at !== null);

// --- upstream probe ------------------------------------------------------
await db.query("select public.mark_upstream_probe($1, 'cooldown', now() + interval '1 minute')", [up[0].id]);
const { rows: probed } = await db.query(
  "select status, error_count, cooldown_until is not null as cooling from public.upstream_keys where id = $1",
  [up[0].id],
);
check("probe stores status", probed[0].status === "cooldown");
check("probe counts an error", Number(probed[0].error_count) === 1);
check("probe sets cooldown", probed[0].cooling === true);

await db.query("select public.mark_upstream_probe($1, null, null)", [up[0].id]);
const { rows: inconclusive } = await db.query(
  "select status, error_count from public.upstream_keys where id = $1",
  [up[0].id],
);
check("inconclusive probe keeps status", inconclusive[0].status === "cooldown");
check("inconclusive probe keeps error count", Number(inconclusive[0].error_count) === 1);

await db.query("select public.mark_upstream_probe($1, 'healthy', null)", [up[0].id]);
const { rows: healed } = await db.query(
  "select status, error_count, cooldown_until from public.upstream_keys where id = $1",
  [up[0].id],
);
check("healthy probe clears cooldown", healed[0].cooldown_until === null);
check("healthy probe resets errors", Number(healed[0].error_count) === 0);

// --- redemption ----------------------------------------------------------
await db.query(
  `insert into public.redemption_codes (code, credits, max_uses)
   values ('TOPUP-AAAA-BBBB', 1000, 2)`,
);
const { rows: redeemed } = await db.query(
  "select public.redeem_code_atomic($1, 'topup-aaaa-bbbb') as balance",
  [secondId],
);
check("redeem credits the user", Number(redeemed[0].balance) === 1000);
await db.query("select public.redeem_code_atomic($1, 'TOPUP-AAAA-BBBB')", [secondId]);
let redeemedError = "";
try {
  await db.query("select public.redeem_code_atomic($1, 'TOPUP-AAAA-BBBB')", [secondId]);
} catch (e) {
  redeemedError = e.message;
}
check("redeem enforces max_uses", redeemedError.includes("CODE_EXHAUSTED"));
let missingError = "";
try {
  await db.query("select public.redeem_code_atomic($1, 'TOPUP-NOPE-NOPE')", [secondId]);
} catch (e) {
  missingError = e.message;
}
check("redeem rejects unknown codes", missingError.includes("CODE_NOT_FOUND"));
await db.query(
  `insert into public.redemption_codes (code, credits, max_uses, expires_at)
   values ('TOPUP-OLD0-CODE', 5, 1, now() - interval '1 day')`,
);
let expiredError = "";
try {
  await db.query("select public.redeem_code_atomic($1, 'TOPUP-OLD0-CODE')", [secondId]);
} catch (e) {
  expiredError = e.message;
}
check("redeem rejects expired codes", expiredError.includes("CODE_EXPIRED"));

// --- admin credit adjust -------------------------------------------------
const { rows: beforeAdjust } = await db.query(
  "select balance_credits from public.profiles where id = $1",
  [secondId],
);
const startBalance = Number(beforeAdjust[0].balance_credits);
const { rows: adjusted } = await db.query(
  "select balance_credits, delta from public.admin_adjust_credits($1, $2)",
  [secondId, 250],
);
check(
  "adjust returns the new balance",
  Number(adjusted[0].balance_credits) === startBalance + 250,
);
check("adjust returns the delta", Number(adjusted[0].delta) === 250);

const { rows: adjustedDown } = await db.query(
  "select balance_credits, delta from public.admin_adjust_credits($1, $2)",
  [secondId, -(startBalance + 1000)],
);
check("adjust floors at zero", Number(adjustedDown[0].balance_credits) === 0);
check(
  "adjust reports the clamped delta",
  Number(adjustedDown[0].delta) === -(startBalance + 250),
);
// leave the balance at the amount the order test expects
await db.query("select public.admin_adjust_credits($1, 2000)", [secondId]);

// --- orders --------------------------------------------------------------
const { rows: order } = await db.query(
  `insert into public.orders (user_id, package_name, amount_display, credits, payment_method, transaction_ref)
   values ($1, 'Starter', '$5', 1, 'bank', 'REF-1') returning id`,
  [secondId],
);
// credits is 1 on purpose: approve must re-derive 5000000 from "Starter".
const { rows: approved } = await db.query(
  "select public.approve_order_atomic($1) as balance",
  [order[0].id],
);
check("approve derives credits from the package", Number(approved[0].balance) === 2000 + 5000000);
let dupRef = "";
try {
  await db.query(
    `insert into public.orders (user_id, package_name, amount_display, credits, payment_method, transaction_ref)
     values ($1, 'Starter', '$5', 1, 'bank', 'REF-1')`,
    [secondId],
  );
} catch (e) {
  dupRef = e.message;
}
check("live transaction ref is unique", dupRef.includes("duplicate key"));
const { rows: orderRow } = await db.query(
  "select status from public.orders where id = $1",
  [order[0].id],
);
check("approve flips status", orderRow[0].status === "approved");
let doubleApprove = "";
try {
  await db.query("select public.approve_order_atomic($1)", [order[0].id]);
} catch (e) {
  doubleApprove = e.message;
}
check("approve is single-use", doubleApprove.includes("ORDER_NOT_PENDING"));

// --- providers + routing -------------------------------------------------
const { rows: providerRow } = await db.query(
  `insert into public.providers (name, slug, base_url, auth_style, chat_path)
   values ('Test provider', 'test-provider', 'https://upstream.test/v1', 'x-api-key', '/chat/completions')
   returning id, auth_style, base_url`,
);
const providerId = providerRow[0].id;
check("provider stores its auth style", providerRow[0].auth_style === "x-api-key");
check("provider stores its origin", providerRow[0].base_url === "https://upstream.test/v1");

const { rows: providerKey } = await db.query(
  `insert into public.upstream_keys (label, api_key, provider_id)
   values ('p-key', 'sk-provider-test', $1) returning provider_id`,
  [providerId],
);
check("key attaches to its provider", providerKey[0].provider_id === providerId);

const { rows: pinnedModel } = await db.query(
  `insert into public.models (alias, name, provider_id, upstream_key_id, upstream_model)
   values ('test-pinned', 'Pinned', $1,
           (select id from public.upstream_keys where api_key = 'sk-provider-test'),
           'upstream-pinned')
   returning provider_id, upstream_key_id`,
  [providerId],
);
check(
  "model pins a provider and key",
  pinnedModel[0].provider_id === providerId && pinnedModel[0].upstream_key_id !== null,
);

// --- wallet purchase -----------------------------------------------------
const { rows: product } = await db.query(
  `insert into public.products (slug, name, category, credits, price_vnd)
   values ('test-buy', 'Test buy', 'credits', 500000, 20000) returning id`,
);
const productId = product[0].id;
const { rows: bigProduct } = await db.query(
  `insert into public.products (slug, name, category, credits, price_vnd)
   values ('test-buy-big', 'Test buy big', 'credits', 1000000, 500000) returning id`,
);
const bigProductId = bigProduct[0].id;

const { rows: funded } = await db.query(
  "select public.admin_wallet_adjust($1, 100000) as wallet",
  [secondId],
);
check("wallet adjust funds the wallet", Number(funded[0].wallet) === 100000);
const { rows: beforeBuy } = await db.query(
  "select balance_credits from public.profiles where id = $1",
  [secondId],
);
const creditsBeforeBuy = Number(beforeBuy[0].balance_credits);

const { rows: bought } = await db.query(
  "select * from public.purchase_product_atomic($1, $2)",
  [secondId, productId],
);
check(
  "purchase moves the wallet",
  Number(bought[0].wallet_vnd) === 80000,
);
check(
  "purchase mints the credits",
  Number(bought[0].balance_credits) === creditsBeforeBuy + 500000,
);
check("purchase reports credits added", Number(bought[0].credits_added) === 500000);

const { rows: walletOrder } = await db.query(
  `select status, payment_method, credits from public.orders
    where user_id = $1 and payment_method = 'wallet'
    order by created_at desc limit 1`,
  [secondId],
);
check("purchase writes an approved wallet order", walletOrder[0]?.status === "approved");
check("wallet order records the pack credits", Number(walletOrder[0]?.credits) === 500000);

let walletError = "";
try {
  await db.query("select * from public.purchase_product_atomic($1, $2)", [
    secondId,
    bigProductId,
  ]);
} catch (e) {
  walletError = e.message;
}
check("purchase rejects an insufficient wallet", walletError.includes("INSUFFICIENT_WALLET"));
const { rows: afterFailedBuy } = await db.query(
  "select wallet_vnd from public.profiles where id = $1",
  [secondId],
);
check("failed purchase leaves the wallet alone", Number(afterFailedBuy[0].wallet_vnd) === 80000);

// --- wallet and credits codes -------------------------------------------
await db.query(
  `insert into public.redemption_codes (code, kind, credits, max_uses)
   values ('WALLET-TEST-CODE', 'wallet', 50000, 1)`,
);
const { rows: walletRedeemed } = await db.query(
  "select public.redeem_code_atomic($1, 'wallet-test-code') as wallet",
  [secondId],
);
check("wallet code credits the wallet", Number(walletRedeemed[0].wallet) === 130000);

const { rows: beforeCreditCode } = await db.query(
  "select balance_credits from public.profiles where id = $1",
  [secondId],
);
await db.query(
  `insert into public.redemption_codes (code, kind, credits, max_uses)
   values ('CREDIT-TEST-CODE', 'credits', 777, 1)`,
);
const { rows: creditRedeemed } = await db.query(
  "select public.redeem_code_atomic($1, 'credit-test-code') as balance",
  [secondId],
);
check(
  "credits code credits the balance",
  Number(creditRedeemed[0].balance) === Number(beforeCreditCode[0].balance_credits) + 777,
);
const { rows: walletAfterCredit } = await db.query(
  "select wallet_vnd from public.profiles where id = $1",
  [secondId],
);
check("credits code leaves the wallet alone", Number(walletAfterCredit[0].wallet_vnd) === 130000);

const { rows: clampedWallet } = await db.query(
  "select public.admin_wallet_adjust($1, -999999) as wallet",
  [secondId],
);
check("wallet adjust returns zero when clamped", Number(clampedWallet[0].wallet) === 0);
const { rows: walletAtZero } = await db.query(
  "select wallet_vnd from public.profiles where id = $1",
  [secondId],
);
check("wallet adjust clamps at zero", Number(walletAtZero[0].wallet_vnd) === 0);

// --- cleanup for the rows inserted above ---------------------------------
await db.query("delete from public.orders where user_id = $1 and payment_method = 'wallet'", [
  secondId,
]);
await db.query(
  "delete from public.redemption_codes where code in ('WALLET-TEST-CODE', 'CREDIT-TEST-CODE')",
);
await db.query("delete from public.products where slug in ('test-buy', 'test-buy-big')");
await db.query("delete from public.models where alias = 'test-pinned'");
await db.query("delete from public.upstream_keys where api_key = 'sk-provider-test'");
await db.query("delete from public.providers where id = $1", [providerId]);

// --- prune ---------------------------------------------------------------
await db.query(
  `insert into public.usage_logs (user_id, endpoint, model, total_tokens, created_at)
   values ($1, 'openai', 'm', 1, now() - interval '90 days')`,
  [secondId],
);
const { rows: pruned } = await db.query("select public.prune_old_usage_logs(30) as n");
check("prune removes old logs", Number(pruned[0].n) >= 1);

// --- updated_at trigger --------------------------------------------------
await db.query("update public.orders set status = 'rejected' where id = $1", [
  order[0].id,
]);
const { rows: touched } = await db.query(
  "select updated_at > created_at as moved from public.orders where id = $1",
  [order[0].id],
);
check("orders updated_at trigger fires", touched[0].moved === true);

// --- constraints ---------------------------------------------------------
let badRole = "";
try {
  await db.query("update public.profiles set role = 'owner' where id = $1", [firstId]);
} catch (e) {
  badRole = e.message;
}
check("role check constraint", badRole.includes("check"));

console.log(fail.length ? `\n${fail.length} FAILED` : "\nALL PASS");
await db.close();
process.exit(fail.length ? 1 : 0);
