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
    seen.push({ key: bearer, model: body.model, stream: !!body.stream, path: req.url, authorization: req.headers.authorization, apiKey: req.headers["x-api-key"], anthropicVersion: req.headers["anthropic-version"], system: body.system });

    if (req.url === "/native/v1/messages") {
      const message = {
        id: "msg_native",
        type: "message",
        role: "assistant",
        model: body.model,
        content: [{ type: "text", text: "Native hello" }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 11, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      };
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const event = (payload) => `event: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`;
        res.write(event({ type: "message_start", message: { ...message, content: [], usage: { ...message.usage, output_tokens: 0 } } }));
        res.write(event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }));
        res.write(event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Native hello" } }));
        res.write(event({ type: "content_block_stop", index: 0 }));
        res.write(event({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 7 } }));
        return res.end(event({ type: "message_stop" }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(message));
    }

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

const [provider, otherProvider, nativeProvider, fullProvider] = await rest("providers", [
  { name: "E2E pool", slug: "e2e-pool", base_url: `http://127.0.0.1:${UPSTREAM_PORT}/provider`, auth_style: "x-api-key", chat_path: "/custom-chat" },
  { name: "Other pool", slug: "e2e-other", base_url: `http://127.0.0.1:${UPSTREAM_PORT}` },
  { name: "Native pool", slug: "e2e-native", base_url: `http://127.0.0.1:${UPSTREAM_PORT}/native/v1`, auth_style: "x-api-key", chat_path: "/messages" },
  { name: "Full endpoint pool", slug: "e2e-full-endpoint", base_url: `http://127.0.0.1:${UPSTREAM_PORT}/full/v1/chat/completions`, chat_path: "/chat/completions" },
]);
const [u1, u2, pinned, outsider, nativeKey, fullKey, cooled] = await rest("upstream_keys", [
  { label: "u1", api_key: "up-429", provider_id: provider.id, base_url: "http://127.0.0.1:1/wrong-key-url", last_used_at: "2001-01-01T00:00:00Z" },
  { label: "u2", api_key: "up-good", provider_id: provider.id, base_url: "http://127.0.0.1:1/wrong-key-url", last_used_at: "2002-01-01T00:00:00Z" },
  { label: "pinned", api_key: "up-pinned", provider_id: provider.id, base_url: "http://127.0.0.1:1/wrong-key-url", last_used_at: new Date().toISOString() },
  { label: "outsider", api_key: "up-outsider", provider_id: otherProvider.id, base_url: `http://127.0.0.1:${UPSTREAM_PORT}`, last_used_at: "2000-01-01T00:00:00Z" },
  { label: "native", api_key: "up-native", provider_id: nativeProvider.id, base_url: "http://127.0.0.1:1/wrong-key-url", last_used_at: new Date().toISOString() },
  { label: "full", api_key: "up-full", provider_id: fullProvider.id, base_url: "http://127.0.0.1:1/wrong-key-url", last_used_at: new Date().toISOString() },
  { label: "cooled", api_key: "up-cooled", provider_id: provider.id, base_url: "http://127.0.0.1:1/wrong-key-url", last_used_at: new Date().toISOString(), cooldown_until: new Date(Date.now() + 600_000).toISOString() },
]);
await sql("delete from models");
await rest("models", [
  { alias: "m1", name: "M1", upstream_model: "gpt-test", provider_id: provider.id, context_window: 8000, price_in_per_mtok: 500000, price_out_per_mtok: 1000000 },
  { alias: "pinned", name: "Pinned", upstream_model: "gpt-pinned", provider_id: provider.id, upstream_key_id: pinned.id },
  { alias: "cooled", name: "Cooled", upstream_model: "gpt-cooled", provider_id: provider.id, upstream_key_id: cooled.id },
  { alias: "inactive", name: "Inactive", upstream_model: "must-not-run", is_active: false },
  { alias: "native-claude", name: "Native Claude", upstream_model: "claude-opus-5-5", provider_id: nativeProvider.id, upstream_key_id: nativeKey.id, context_window: 200000, price_in_per_mtok: 500000, price_out_per_mtok: 1000000 },
  { alias: "full", name: "Full endpoint", upstream_model: "gpt-full", provider_id: fullProvider.id, upstream_key_id: fullKey.id },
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

// native anthropic upstream (chat_path /messages)
const nativeStart = seen.length;
const nres = await chat(good.plain, { model: "native-claude", messages: [{ role: "system", content: "be nice" }, { role: "user", content: "hi" }] });
const nbody = await nres.json();
check("native chat -> 200", nres.status === 200, JSON.stringify(nbody).slice(0, 160));
check("native chat returns chat.completion", nbody.object === "chat.completion" && nbody.choices?.[0]?.message?.content === "Native hello" && nbody.model === "native-claude", JSON.stringify(nbody).slice(0, 200));
check("native chat reports anthropic usage", nbody.usage?.prompt_tokens === 11 && nbody.usage?.completion_tokens === 7, JSON.stringify(nbody.usage));
check("native chat finish reason mapped", nbody.choices?.[0]?.finish_reason === "stop", String(nbody.choices?.[0]?.finish_reason));
const nseen = seen[nativeStart];
check("native chat hits the exact messages path", nseen?.path === "/native/v1/messages", nseen?.path);
check("native chat maps the upstream model", nseen?.model === "claude-opus-5-5", nseen?.model);
check("native chat uses its pinned key", nseen?.key === "up-native" && nseen?.apiKey === "up-native" && !nseen?.authorization, JSON.stringify(nseen));
check("native chat sends anthropic-version", nseen?.anthropicVersion === "2023-06-01", nseen?.anthropicVersion);
check("native chat converts system to leading blocks", JSON.stringify(nseen?.system) === JSON.stringify([{ type: "text", text: "be nice" }]), JSON.stringify(nseen?.system));
await new Promise((r) => setTimeout(r, 400));
logs = await usageRows();
check("native chat billed from upstream tokens", logs.at(-1)?.prompt_tokens === 11 && logs.at(-1)?.completion_tokens === 7 && logs.at(-1)?.credits_charged === 13, JSON.stringify(logs.at(-1)));
check("native chat usage endpoint tagged openai", logs.at(-1)?.endpoint === "openai" && logs.at(-1)?.model === "native-claude");

const nstream = await chat(good.plain, { model: "native-claude", stream: true, stream_options: { include_usage: true }, messages: [{ role: "user", content: "hi" }] });
const ntext = await nstream.text();
check("native chat stream returns SSE", nstream.headers.get("content-type")?.includes("text/event-stream") === true);
check("native chat stream translates deltas", ntext.includes("Native hello") && ntext.includes("[DONE]") && !ntext.includes("message_start"));
const nchunks = ntext.split("\n").filter((l) => l.startsWith("data: ") && !l.includes("[DONE]")).map((l) => JSON.parse(l.slice(6)));
check("native chat stream renames model", nchunks.every((c) => c.model === "native-claude"));
check("native chat stream emits usage chunk", nchunks.some((c) => c.usage?.prompt_tokens === 11 && c.usage?.completion_tokens === 7));
await new Promise((r) => setTimeout(r, 600));
logs = await usageRows();
check("native chat stream billed", logs.at(-1)?.prompt_tokens === 11 && logs.at(-1)?.completion_tokens === 7 && logs.at(-1)?.credits_charged === 13, JSON.stringify(logs.at(-1)));

const nmsgStart = seen.length;
const nmsg = await fetch(`${base}/v1/messages`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-api-key": good.plain, "anthropic-version": "2023-06-01" },
  body: JSON.stringify({ model: "native-claude", max_tokens: 64, system: [{ type: "text", text: "native" }], messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }),
});
const nmsgBody = await nmsg.json();
check("native messages -> 200", nmsg.status === 200, JSON.stringify(nmsgBody).slice(0, 160));
check("native messages passes the anthropic body through", nmsgBody.type === "message" && nmsgBody.content?.[0]?.text === "Native hello");
check("native messages rewrites the public alias", nmsgBody.model === "native-claude", nmsgBody.model);
check("native messages preserves anthropic usage", nmsgBody.usage?.input_tokens === 11 && nmsgBody.usage?.output_tokens === 7, JSON.stringify(nmsgBody.usage));
check("native messages preserves native fields", JSON.stringify(seen[nmsgStart]?.system) === JSON.stringify([{ type: "text", text: "native" }]), JSON.stringify(seen[nmsgStart]?.system));
await new Promise((r) => setTimeout(r, 400));
logs = await usageRows();
check("native messages billed", logs.at(-1)?.prompt_tokens === 11 && logs.at(-1)?.completion_tokens === 7 && logs.at(-1)?.credits_charged === 13, JSON.stringify(logs.at(-1)));
check("native messages endpoint tagged anthropic", logs.at(-1)?.endpoint === "anthropic");

const nstreamRes = await fetch(`${base}/v1/messages`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-api-key": good.plain },
  body: JSON.stringify({ model: "native-claude", max_tokens: 64, stream: true, messages: [{ role: "user", content: "hi" }] }),
});
const nstreamText = await nstreamRes.text();
check("native messages stream returns SSE", nstreamRes.headers.get("content-type")?.includes("text/event-stream") === true);
check("native messages stream passes events through", nstreamText.includes("event: message_start") && nstreamText.includes("event: message_stop") && nstreamText.includes("Native hello") && !nstreamText.includes("[DONE]"));
const nstart = nstreamText.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "message_start");
check("native messages stream renames model", nstart?.message?.model === "native-claude", nstart?.message?.model);
await new Promise((r) => setTimeout(r, 600));
logs = await usageRows();
check("native messages stream billed", logs.at(-1)?.prompt_tokens === 11 && logs.at(-1)?.completion_tokens === 7 && logs.at(-1)?.credits_charged === 13, JSON.stringify(logs.at(-1)));

// A provider saved with the full endpoint in base_url must not get chat_path
// appended again (that posted to /v1/chat/completions/chat/completions).
const fullStart = seen.length;
const fullRes = await chat(good.plain, { model: "full", messages: [{ role: "user", content: "hi" }] });
await fullRes.text();
check("full-endpoint provider -> 200", fullRes.status === 200, String(fullRes.status));
check("full-endpoint base_url is not doubled", seen.length === fullStart + 1 && seen.at(-1)?.path === "/full/v1/chat/completions", JSON.stringify(seen.slice(fullStart)));
check("full-endpoint uses its pinned key", seen.at(-1)?.key === "up-full", seen.at(-1)?.key);

// A client whose own base URL is the full endpoint posts to the doubled path.
const doubledStart = seen.length;
const doubled = await fetch(`${base}/v1/chat/completions/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${good.plain}` },
  body: JSON.stringify({ model: "m1", messages: [{ role: "user", content: "hi" }] }),
});
await doubled.text();
check("doubled inbound path -> 200", doubled.status === 200, String(doubled.status));
check("doubled inbound path is collapsed", seen.length === doubledStart + 1 && seen.at(-1)?.path === "/provider/custom-chat", seen.at(-1)?.path);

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
const exhaustedBody = await exhaustedResponse.json().catch(() => ({}));
check("exhausted pin fails without pool spillover", exhaustedResponse.status === 502 && seen.length === exhaustedStart);
check("exhausted pin names the quota block", exhaustedBody?.error?.message?.includes("out of quota") === true, JSON.stringify(exhaustedBody));

// A pin inside its cooldown window makes no upstream attempt; the reply must
// say so instead of the bare "no upstream" fallback.
const cooledStart = seen.length;
const cooledResponse = await chat(good.plain, { model: "cooled", messages: [{ role: "user", content: "hi" }] });
const cooledBody = await cooledResponse.json().catch(() => ({}));
check("cooling pin fails without an upstream attempt", cooledResponse.status === 502 && seen.length === cooledStart);
check("cooling pin names the cooldown", cooledBody?.error?.message?.includes("cooling down") === true, JSON.stringify(cooledBody));
const cooledMessages = await fetch(`${base}/v1/messages`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-api-key": good.plain },
  body: JSON.stringify({ model: "cooled", max_tokens: 32, messages: [{ role: "user", content: "hi" }] }),
});
const cooledMessagesBody = await cooledMessages.json().catch(() => ({}));
check("cooling pin names the cooldown on /v1/messages", cooledMessages.status === 502 && cooledMessagesBody?.error?.message?.includes("cooling down") === true, JSON.stringify(cooledMessagesBody));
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
