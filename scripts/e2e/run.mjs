// End-to-end gateway test: mock Supabase + fake upstream + real Next server.
import http from "node:http";
import { spawn } from "node:child_process";
import { sha256Hex } from "./hash.mjs";

const SUPABASE_PORT = 4556;
const UPSTREAM_PORT = 4557;
const APP_PORT = 3200;
const fail = [];
const check = (name, cond, extra = "") => {
  if (!cond) fail.push(name);
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${!cond && extra ? ` — ${extra}` : ""}`);
};

// ---- mock supabase -------------------------------------------------------
const mock = spawn(process.execPath, ["scripts/e2e/mock-supabase.mjs", String(SUPABASE_PORT)], {
  stdio: ["ignore", "pipe", "pipe"],
});
await new Promise((r) => mock.stdout.once("data", r));
mock.stderr.on("data", (d) => process.env.E2E_DEBUG && process.stderr.write(d));
process.on("exit", () => mock.kill());

// ---- fake upstream -------------------------------------------------------
const seen = [];
let upstreamMode = "normal";
const upstream = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = JSON.parse(raw || "{}");
    const bearer = (req.headers.authorization || req.headers["x-api-key"] || "").replace("Bearer ", "");
    seen.push({ key: bearer, model: body.model, stream: !!body.stream, path: req.url, authorization: req.headers.authorization, apiKey: req.headers["x-api-key"] });

    if (bearer === "up-429") {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "60" });
      return res.end(JSON.stringify({ error: { message: "slow down", type: "rate_limit" } }));
    }
    if (bearer === "up-boom") {
      res.writeHead(503, { "content-type": "application/json" });
      return res.end("nope");
    }

    if (upstreamMode === "invalid-json-shape") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end("{}");
    }
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta, usage) =>
        `data: ${JSON.stringify({
          id: "chunk",
          object: "chat.completion.chunk",
          model: body.model,
          choices: delta ? [{ index: 0, delta: { content: delta } }] : [],
          ...(usage ? { usage } : {}),
        })}\n\n`;
      if (upstreamMode === "partial-usage") {
        res.write(chunk("Hello world", { prompt_tokens: 10 }));
        return res.end("data: [DONE]\n\n");
      }
      res.write(chunk("Hello"));
      res.write(chunk(" world"));
      res.write(chunk(null, { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }));
      res.end("data: [DONE]\n\n");
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "cmpl",
        object: "chat.completion",
        model: body.model,
        choices: [{ index: 0, message: { role: "assistant", content: "hi there" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      }),
    );
  });
});
await new Promise((r) => upstream.listen(UPSTREAM_PORT, r));

// ---- seed (through the mock REST API) ------------------------------------
async function rest(table, body, method = "POST", params = "") {
  const res = await fetch(`http://127.0.0.1:${SUPABASE_PORT}/rest/v1/${table}${params}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const out = await res.json().catch(() => null);
  if (process.env.E2E_DEBUG && !res.ok) {
    process.stderr.write(`REST ${method} ${table} -> ${res.status} ${JSON.stringify(out)}\n`);
  }
  if (!res.ok) throw new Error(`REST ${method} ${table}: ${JSON.stringify(out)}`);
  return out;
}

async function sql(text, params = []) {
  const res = await fetch(`http://127.0.0.1:${SUPABASE_PORT}/rest/v1/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sql: text, params }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(JSON.stringify(data));
  return data;
}

const mkUser = async (email, balance = 0, banned = false) => {
  const rows = await sql(
    "insert into auth.users (email) values ($1) returning id, email",
    [email],
  );
  const id = rows[0].id;
  const now = new Date().toISOString();
  await sql(
    `insert into profiles (id, email, balance_credits, is_banned, created_at)
     values ($1,$2,$3,$4,$5)
     on conflict (id) do update
       set balance_credits = excluded.balance_credits,
           is_banned = excluded.is_banned`,
    [id, email, balance, banned, now],
  );
  return id;
};

await sql(
  `insert into settings (key, value) values
     ('models', $1::jsonb),
     ('pricing', $2::jsonb),
     ('site_name', $3::jsonb)
   on conflict (key) do update set value = excluded.value`,
  [
    JSON.stringify([
      { id: "legacy-only", alias: "legacy-only", upstream_model: "wrong-legacy", name: "Legacy", context_window: 8000, price_in_per_mtok: 1, price_out_per_mtok: 1, active: true },
    ]),
    JSON.stringify({ in_per_mtok: 300, out_per_mtok: 900 }),
    JSON.stringify("E2E"),
  ],
);

const p1 = await mkUser("a@b.c", 1000);
const pZero = await mkUser("z@b.c", 0);
const pBanned = await mkUser("x@b.c", 1000, true);

async function key(userId, name, extra = {}) {
  const plain = `sk-hub-${name}-${crypto.randomUUID().replace(/-/g, "")}`;
  const row = (await rest("api_keys", [{
    user_id: userId, name, key_hash: await sha256Hex(plain),
    key_display: plain.slice(0, 11) + "…" + plain.slice(-4),
    rpm_limit: 50, ...extra,
  }]))[0];
  return { row, plain };
}

const good = await key(p1, "good");
const rpmKey = await key(p1, "rpm", { rpm_limit: 2 });
const zeroKey = await key(pZero, "zero");
const bannedKey = await key(pBanned, "banned");
const disabled = await key(p1, "off", { is_active: false });

const [provider, otherProvider] = await rest("providers", [
  { name: "E2E pool", slug: "e2e-pool", base_url: `http://127.0.0.1:${UPSTREAM_PORT}/provider`, auth_style: "x-api-key", chat_path: "/custom-chat" },
  { name: "Other pool", slug: "e2e-other", base_url: `http://127.0.0.1:${UPSTREAM_PORT}` },
]);
const [u1, u2, pinned, outsider] = await rest("upstream_keys", [
  { label: "u1", api_key: "up-429", provider_id: provider.id, base_url: "http://127.0.0.1:1/wrong-key-url", last_used_at: "2001-01-01T00:00:00Z" },
  { label: "u2", api_key: "up-good", provider_id: provider.id, base_url: "http://127.0.0.1:1/wrong-key-url", last_used_at: "2002-01-01T00:00:00Z" },
  { label: "pinned", api_key: "up-pinned", provider_id: provider.id, base_url: "http://127.0.0.1:1/wrong-key-url", last_used_at: new Date().toISOString() },
  { label: "outsider", api_key: "up-outsider", provider_id: otherProvider.id, base_url: `http://127.0.0.1:${UPSTREAM_PORT}`, last_used_at: "2000-01-01T00:00:00Z" },
]);
await sql("delete from models");
await rest("models", [
  { alias: "m1", name: "M1", upstream_model: "gpt-test", provider_id: provider.id, context_window: 8000, price_in_per_mtok: 500000, price_out_per_mtok: 1000000 },
  { alias: "pinned", name: "Pinned", upstream_model: "gpt-pinned", provider_id: provider.id, upstream_key_id: pinned.id },
  { alias: "inactive", name: "Inactive", upstream_model: "must-not-run", is_active: false },
]);

if (process.env.E2E_DEBUG) {
  const counts = await sql("select count(*)::int as n from api_keys");
  process.stderr.write(`seeded keys: ${JSON.stringify(counts)}\n`);
}

// ---- app ----------------------------------------------------------------
const app = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "-p", String(APP_PORT)],
  {
    env: {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${SUPABASE_PORT}`,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      SUPABASE_SERVICE_ROLE_KEY: "service",
      NEXT_PUBLIC_SITE_URL: `http://127.0.0.1:${APP_PORT}`,
      CRON_SECRET: "cronsecret",
      INGEST_SECRET: "ingestsecret",
      INGEST_BASE_URL: `http://127.0.0.1:${UPSTREAM_PORT}`,
      NODE_ENV: "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
process.on("exit", () => app.kill());
app.stderr.on("data", (d) => process.env.E2E_DEBUG && process.stderr.write(d));

let ready = false;
for (let i = 0; i < 60; i += 1) {
  try {
    await fetch(`http://127.0.0.1:${APP_PORT}/banned`);
    ready = true;
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 500));
  }
}
check("app boots", ready);
if (!ready) process.exit(1);

const base = `http://127.0.0.1:${APP_PORT}`;
const chat = (keyValue, body, headers = {}) =>
  fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${keyValue}`, ...headers },
    body: JSON.stringify(body),
  });

const usageRows = async () => (await rest("usage_logs?select=*", null, "GET")) ?? [];
const profile = async (id) => (await rest(`profiles?select=balance_credits&id=eq.${id}`, null, "GET"))[0];
const upstreamRow = async (id) => (await rest(`upstream_keys?select=status,cooldown_until&id=eq.${id}`, null, "GET"))[0];

// ---- assertions ---------------------------------------------------------
const noAuth = await fetch(`${base}/v1/chat/completions`, { method: "POST", body: "{}" });
check("missing key -> 401", noAuth.status === 401);

const badKey = await chat("sk-hub-nope", { model: "m1", messages: [{ role: "user", content: "hi" }] });
check("unknown key -> 401", badKey.status === 401);

const offRes = await chat(disabled.plain, { model: "m1", messages: [{ role: "user", content: "hi" }] });
check("disabled key -> 403", offRes.status === 403);

const bannedRes = await chat(bannedKey.plain, { model: "m1", messages: [{ role: "user", content: "hi" }] });
check("banned user -> 403", bannedRes.status === 403);

const zeroRes = await chat(zeroKey.plain, { model: "m1", messages: [{ role: "user", content: "hi" }] });
check("empty balance -> 402", zeroRes.status === 402);

const validationStart = seen.length;
for (const endpoint of ["chat/completions", "messages"]) {
  for (const body of [null, [], { model: "m1", max_tokens: 64, messages: [null] }]) {
    const response = await fetch(`${base}/v1/${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": good.plain },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    check(`${endpoint} rejects malformed body ${JSON.stringify(body)}`, response.status === 400 && payload?.error?.type === "invalid_request_error");
  }
}
check("malformed bodies never reach upstream", seen.length === validationStart);

const noModel = await chat(good.plain, { model: "nope", messages: [{ role: "user", content: "hi" }] });
check("unknown model -> 404", noModel.status === 404);

const okRes = await chat(good.plain, { model: "m1", messages: [{ role: "user", content: "hi" }] });
const okBody = await okRes.json();
check("success after failover -> 200", okRes.status === 200, JSON.stringify(okBody).slice(0, 120));
check("upstream alias mapped", seen.at(-1)?.model === "gpt-test", seen.at(-1)?.model);
check("429 upstream put on cooldown", (await upstreamRow(u1.id))?.status === "cooldown");
check("healthy upstream stays healthy", (await upstreamRow(u2.id))?.status === "healthy");
check("provider pool failover stays isolated", seen.length === 2 && seen[0].key === "up-429" && seen[1].key === "up-good", JSON.stringify(seen));
check("provider overrides key URL and chat path", seen.every((s) => s.path === "/provider/custom-chat"));
check("provider selects x-api-key auth", seen.every((s) => s.apiKey === s.key && !s.authorization));

await new Promise((r) => setTimeout(r, 400));
let logs = await usageRows();
check("usage logged once", logs.length === 1, `rows=${logs.length}`);
check("usage tokens recorded", logs[0]?.prompt_tokens === 10 && logs[0]?.completion_tokens === 20);
check("credits charged", logs[0]?.credits_charged === 25, String(logs[0]?.credits_charged));
check("endpoint tagged openai", logs[0]?.endpoint === "openai");
const afterPay = await profile(p1);
check("balance deducted", afterPay.balance_credits === 975, JSON.stringify(afterPay));

// streaming
const sres = await chat(good.plain, { model: "m1", stream: true, messages: [{ role: "user", content: "hi" }] });
const text = await sres.text();
check("stream returns SSE", sres.headers.get("content-type")?.includes("text/event-stream") === true);
check("stream passes chunks", text.includes("Hello") && text.includes("[DONE]"));
await new Promise((r) => setTimeout(r, 600));
logs = await usageRows();
check("stream bills usage", logs.length === 2 && logs[1].completion_tokens === 20, `rows=${logs.length}`);

// anthropic translation
const ares = await fetch(`${base}/v1/messages`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-api-key": good.plain, "anthropic-version": "2023-06-01" },
  body: JSON.stringify({ model: "m1", max_tokens: 64, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }),
});
const abody = await ares.json();
check("anthropic non-stream 200", ares.status === 200, JSON.stringify(abody).slice(0, 160));
check("anthropic shape", abody.type === "message" && abody.role === "assistant" && Array.isArray(abody.content));

const astream = await fetch(`${base}/v1/messages`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-api-key": good.plain },
  body: JSON.stringify({ model: "m1", max_tokens: 64, stream: true, messages: [{ role: "user", content: "hi" }] }),
});
const events = await astream.text();
for (const name of ["message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop"]) {
  check(`anthropic stream emits ${name}`, events.includes(`event: ${name}`));
}
const streamPayloads = events.split("\n").filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5)));
check("anthropic stream contains only translated events", streamPayloads.every((event) => typeof event.type === "string") && !events.includes("[DONE]"));
check("anthropic stream text translated exactly once", streamPayloads.filter((event) => event.type === "content_block_delta").map((event) => event.delta.text).join("") === "Hello world");
await new Promise((r) => setTimeout(r, 600));
logs = await usageRows();
check("anthropic usage tagged", logs.at(-1)?.endpoint === "anthropic");

// Regression cases use an isolated key so the ordinary RPM assertions stay unchanged.
const regressionKey = await key(p1, "regressions");
for (const endpoint of ["chat/completions", "messages"]) {
  upstreamMode = "invalid-json-shape";
  const before = (await usageRows()).length;
  const bad = await fetch(`${base}/v1/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": regressionKey.plain },
    body: JSON.stringify({ model: "m1", max_tokens: 64, messages: [{ role: "user", content: "hi" }] }),
  });
  check(`${endpoint} rejects successful HTTP with malformed completion`, bad.status === 502);
  await bad.text();
  const invalidLogs = await usageRows();
  check(`${endpoint} malformed completion is not charged`, invalidLogs.length === before + 1 && invalidLogs.at(-1)?.credits_charged === 0);

  upstreamMode = "partial-usage";
  const partial = await fetch(`${base}/v1/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": regressionKey.plain },
    body: JSON.stringify({ model: "m1", max_tokens: 64, stream: true, messages: [{ role: "user", content: "hi" }] }),
  });
  await partial.text();
  const partialLogs = await usageRows();
  check(`${endpoint} estimates missing completion usage alongside content`, partialLogs.at(-1)?.prompt_tokens === 10 && partialLogs.at(-1)?.completion_tokens === 3);
}
upstreamMode = "normal";

// rpm
for (let i = 0; i < 2; i += 1) {
  await chat(rpmKey.plain, { model: "m1", messages: [{ role: "user", content: "hi" }] });
}
const limited = await chat(rpmKey.plain, { model: "m1", messages: [{ role: "user", content: "hi" }] });
check("rpm overflow -> 429", limited.status === 429);
check("retry-after set", limited.headers.get("retry-after") === "60");

// models + cron + status
const models = await fetch(`${base}/v1/models`);
const mbody = await models.json();
check("models lists table aliases", ["m1", "pinned"].every((alias) => mbody.data?.some((m) => m.id === alias)));
check("models excludes inactive and legacy settings", !mbody.data?.some((m) => ["inactive", "legacy-only", "gpt-4o-mini"].includes(m.id)));
check("models uses table pricing", mbody.data?.find((m) => m.id === "m1")?.pricing?.in_per_mtok === 500000);
const inactiveStart = seen.length;
for (const alias of ["inactive", "legacy-only"]) {
  const response = await chat(good.plain, { model: alias, messages: [{ role: "user", content: "hi" }] });
  check(`${alias} cannot route -> 404`, response.status === 404);
}
check("unavailable aliases never reach upstream", seen.length === inactiveStart);

// Keep another eligible key older than the pin: choosing the pool must fail this test.
await rest(`upstream_keys?id=eq.${u2.id}`, { last_used_at: "2000-01-01T00:00:00Z" }, "PATCH");
const pinStart = seen.length;
const pinnedResponse = await chat(good.plain, { model: "pinned", messages: [{ role: "user", content: "hi" }] });
await pinnedResponse.text();
check("pinned model uses only its key", pinnedResponse.status === 200 && seen.length === pinStart + 1 && seen.at(-1)?.key === "up-pinned" && seen.at(-1)?.model === "gpt-pinned");
await rest(`upstream_keys?id=eq.${pinned.id}`, { status: "exhausted" }, "PATCH");
const exhaustedStart = seen.length;
const exhaustedResponse = await chat(good.plain, { model: "pinned", messages: [{ role: "user", content: "hi" }] });
await exhaustedResponse.text();
check("exhausted pin fails without pool spillover", exhaustedResponse.status === 502 && seen.length === exhaustedStart);
await rest(`providers?id=eq.${provider.id}`, { is_active: false }, "PATCH");
const disabledStart = seen.length;
const disabledProviderResponse = await chat(good.plain, { model: "m1", messages: [{ role: "user", content: "hi" }] });
await disabledProviderResponse.text();
check("disabled provider cannot serve or spill pools", disabledProviderResponse.status === 502 && seen.length === disabledStart);
await rest(`providers?id=eq.${provider.id}`, { is_active: true }, "PATCH");
const cronBad = await fetch(`${base}/api/cron/maintenance`);
check("cron rejects without secret", cronBad.status === 401);
const cronOk = await fetch(`${base}/api/cron/maintenance`, { headers: { authorization: "Bearer cronsecret" } });
check("cron runs", cronOk.status === 200);

// uppercase / no-prefix header variants
const viaHeader = await fetch(`${base}/v1/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-api-key": good.plain },
  body: JSON.stringify({ model: "m1", messages: [{ role: "user", content: "hi" }] }),
});
check("x-api-key accepted on openai route", viaHeader.status === 200);

// ---- ingest -------------------------------------------------------------
const ingest = (body, secret = "ingestsecret") =>
  fetch(`${base}/api/ingest/upstreams`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret ? { "x-ingest-secret": secret } : {}),
    },
    body: JSON.stringify(body),
  });
const poolRow = async (key) =>
  (await rest(`upstream_keys?select=label,base_url,is_active&api_key=eq.${encodeURIComponent(key)}`, null, "GET"))[0];

const noSecret = await ingest({ keys: ["thk_ingest_a"] }, "");
check("ingest rejects without secret", noSecret.status === 401);
const wrongSecret = await ingest({ keys: ["thk_ingest_a"] }, "nope");
check("ingest rejects a wrong secret", wrongSecret.status === 401);

const firstIngest = await ingest({ keys: ["thk_ingest_a"], label: "reg-a" });
const firstBody = await firstIngest.json();
check("ingest inserts", firstIngest.status === 200 && firstBody.inserted === 1 && firstBody.updated === 0, JSON.stringify(firstBody));
const rowA = await poolRow("thk_ingest_a");
check("ingest applies label", rowA?.label === "reg-a");
check("ingest falls back to INGEST_BASE_URL", rowA?.base_url === `http://127.0.0.1:${UPSTREAM_PORT}`);
check("ingest lands active", rowA?.is_active === true);

const again = await ingest({ keys: ["thk_ingest_a"], label: "reg-a2", base_url: "https://other.example/v1/" });
const againBody = await again.json();
check("re-ingest updates instead of duplicating", again.status === 200 && againBody.updated === 1 && againBody.inserted === 0, JSON.stringify(againBody));
const rowB = await poolRow("thk_ingest_a");
check("re-ingest refreshes label", rowB?.label === "reg-a2");
check("re-ingest strips the trailing slash", rowB?.base_url === "https://other.example/v1");

await rest("upstream_keys?api_key=eq.thk_ingest_a", { is_active: false }, "PATCH");
await ingest({ keys: ["thk_ingest_a"], label: "reg-a3" });
check("re-ingest keeps a disabled key disabled", (await poolRow("thk_ingest_a"))?.is_active === false);

const mixed = await ingest({ keys: ["thk_ingest_b", "thk_ingest_a", "thk_ingest_b"], label: "reg" });
const mixedBody = await mixed.json();
check("ingest dedupes within a request", mixed.status === 200 && mixedBody.inserted === 1 && mixedBody.updated === 1, JSON.stringify(mixedBody));
const badUrl = await ingest({ keys: ["thk_ingest_c"], base_url: "ftp://x" });
check("ingest rejects a non-http base_url", badUrl.status === 400);
const empty = await ingest({ keys: ["  "] });
check("ingest rejects an empty key list", empty.status === 400);

const withQuery = await ingest({ keys: ["thk_ingest_q"], base_url: "https://q.example/v1/?api-version=2024-01-01#frag" });
const rowQ = await poolRow("thk_ingest_q");
check("ingest keeps the query and drops the fragment", withQuery.status === 200 && rowQ?.base_url === "https://q.example/v1?api-version=2024-01-01");

// ---- commerce: SQL/RPC only, NOT HTTP ------------------------------------
// shortcut: mock has no GoTrue session/cookie auth; add it before claiming purchase-route coverage.
console.log("\nCommerce checks use mock PostgREST RPC + SQL, not /api/user/purchase HTTP.");
const buyer = await mkUser("wallet@b.c", 123);
await sql("update profiles set wallet_vnd = 20000 where id = $1", [buyer]);
const [product] = await rest("products", [{ slug: "e2e-wallet", name: "E2E wallet pack", price_vnd: 15000, credits: 1000000 }]);
const purchased = await rest("rpc/purchase_product_atomic", { p_product: product.id, p_user: buyer });
check("RPC purchase returns table rows", Array.isArray(purchased) && purchased.length === 1);
check("RPC purchase debits wallet and credits balance", purchased[0]?.wallet_vnd === 5000 && purchased[0]?.balance_credits === 1000123 && purchased[0]?.credits_added === 1000000, JSON.stringify(purchased));
const balances = async () => (await sql("select wallet_vnd, balance_credits from profiles where id = $1", [buyer]))[0];
const orders = async () => sql("select credits, payment_method, status, package_name from orders where user_id = $1", [buyer]);
const beforeRejected = await balances();
check("SQL purchase balances persisted", beforeRejected.wallet_vnd === 5000 && beforeRejected.balance_credits === 1000123);
const purchasedOrders = await orders();
check("SQL purchase creates one approved wallet order", purchasedOrders.length === 1 && purchasedOrders[0].credits === 1000000 && purchasedOrders[0].payment_method === "wallet" && purchasedOrders[0].status === "approved" && purchasedOrders[0].package_name === product.name);
const rejected = await fetch(`http://127.0.0.1:${SUPABASE_PORT}/rest/v1/rpc/purchase_product_atomic`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ p_user: buyer, p_product: product.id }),
});
const rejectedBody = await rejected.json();
check("RPC rejects insufficient wallet", !rejected.ok && rejectedBody.message?.includes("INSUFFICIENT_WALLET"), JSON.stringify(rejectedBody));
const afterRejected = await balances();
check("SQL insufficient wallet leaves both balances unchanged", afterRejected.wallet_vnd === beforeRejected.wallet_vnd && afterRejected.balance_credits === beforeRejected.balance_credits, JSON.stringify(afterRejected));
check("SQL insufficient wallet creates no order", JSON.stringify(await orders()) === JSON.stringify(purchasedOrders));

// ---- callback next= -----------------------------------------------------
const callback = (next) =>
  fetch(`${base}/auth/callback?next=${encodeURIComponent(next)}`, { redirect: "manual" });
const cbDark = await callback("https://gateway.invalid//evil.com");
const cbDarkLoc = cbDark.headers.get("location") ?? "";
check("callback collapses a double-slash next", cbDark.status === 307 && cbDarkLoc.includes("next=%2Fevil.com") && !cbDarkLoc.includes("%2F%2Fevil.com"), cbDarkLoc);
const cbOk = await callback("/dashboard/billing?x=1");
check("callback keeps a normal next", (cbOk.headers.get("location") ?? "").includes("next=%2Fdashboard%2Fbilling%3Fx%3D1"));
const cbOff = await callback("javascript:alert(1)");
check("callback rejects a foreign scheme", (cbOff.headers.get("location") ?? "").includes("next=%2Fdashboard"));

console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join(", ")}` : "\nALL PASS");
app.kill();
upstream.close();
mock.kill();
process.exit(fail.length ? 1 : 0);
