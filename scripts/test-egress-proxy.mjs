// Regression tests for the upstream egress proxy path: rotation, 429 retry,
// env fallback and the allowlist/redirect checks that must survive it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import net from "node:net";
import vm from "node:vm";
import ts from "typescript";

const agents = [];
class ProxyAgent {
  constructor(url) {
    this.url = url;
    agents.push(this);
  }
}

function load(relative, imports) {
  const filename = new URL(relative, import.meta.url);
  const source = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const context = {
    exports: {},
    process,
    ReadableStream,
    URL,
    Headers,
    Response,
    TextEncoder,
    TextDecoder,
    fetch: (input, init) => {
      calls.push([input, init]);
      return globalThis.fetch(input, init);
    },
    require(id) {
      assert.ok(Object.hasOwn(imports, id), `Unexpected import: ${id}`);
      return imports[id];
    },
  };
  vm.runInNewContext(source, context, { filename: filename.pathname });
  return context.exports;
}

let calls = [];
let plan = [];

function reset() {
  calls = [];
  plan = [];
  agents.length = 0;
  delete process.env.UPSTREAM_PROXY_URLS;
}

function respond(status = 200, headers = {}) {
  return {
    status,
    headers: new Headers(headers),
    body: {
      cancelled: false,
      async cancel() {
        this.cancelled = true;
      },
    },
  };
}

// Each global-fetch call shifts the next scripted response.
globalThis.fetch = async () => {
  const next = plan.shift();
  if (!next) throw new Error("unexpected fetch");
  return next;
};

function ckeyStub(overrides = {}) {
  const state = {
    configured: false,
    queue: [],
    invalidations: 0,
    calls: 0,
    ...overrides,
  };
  state.module = {
    ckeyConfigured: () => state.configured,
    ckeyProxyUrl: async () => {
      state.calls += 1;
      return state.queue.shift() ?? null;
    },
    ckeyInvalidate: () => {
      state.invalidations += 1;
    },
  };
  return state;
}

let ckey = ckeyStub();
function loadEgress() {
  return load("../src/lib/egress.ts", {
    "node:net": net,
    undici: { ProxyAgent },
    "./ckey-proxy": ckey.module,
  });
}

let { fetchUpstream, hostAllowed } = loadEgress();

const P1 = "http://u:p@10.0.0.1:8080";
const P2 = "http://u:p@10.0.0.2:8080";

async function main() {
  // 1. No proxies anywhere -> plain fetch, no dispatcher, unchanged shape.
  reset();
  plan = [respond(200)];
  let res = await fetchUpstream("https://api.example.com/v1/chat", {
    method: "POST",
  });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.equal("dispatcher" in calls[0][1], false);
  assert.equal(calls[0][1].redirect, "manual");
  console.log("ok  plain fetch without proxies");

  // 2. Env fallback when the caller passes nothing.
  reset();
  process.env.UPSTREAM_PROXY_URLS = `${P1}, ${P2}`;
  plan = [respond(200), respond(200)];
  await fetchUpstream("https://api.example.com/v1/chat", {});
  await fetchUpstream("https://api.example.com/v1/chat", {});
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0][1].dispatcher, calls[1][1].dispatcher);
  for (const [, init] of calls) {
    assert.ok([P1, P2].includes(init.dispatcher.url));
  }
  assert.equal(agents.length, 2, "one cached agent per proxy");
  console.log("ok  env fallback rotates per call, agents cached");

  // 3. Explicit list wins over the env list.
  reset();
  process.env.UPSTREAM_PROXY_URLS = "http://env:1@9.9.9.9:1";
  plan = [respond(200)];
  await fetchUpstream("https://api.example.com/x", {}, { proxyUrls: [P1] });
  assert.equal(calls[0][1].dispatcher.url, P1);
  console.log("ok  explicit list overrides env");

  // 4. 429 on one proxy -> the dead body is cancelled and the next proxy is
  //    tried within the same logical call.
  reset();
  const limited = respond(429);
  plan = [limited, respond(200)];
  res = await fetchUpstream("https://api.example.com/x", {}, {
    proxyUrls: [P1, P2],
  });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0][1].dispatcher.url, calls[1][1].dispatcher.url);
  assert.equal(limited.body.cancelled, true);
  console.log("ok  429 rotates to the next proxy immediately");

  // 5. Every proxy limited -> the last 429 is returned, attempts are bounded.
  reset();
  plan = [respond(429), respond(429), respond(429), respond(429)];
  res = await fetchUpstream("https://api.example.com/x", {}, {
    proxyUrls: [P1, P2],
  });
  assert.equal(res.status, 429);
  assert.equal(calls.length, 2, "one attempt per proxy, capped at 3");
  console.log("ok  exhausted proxies return the last 429 after bounded retries");

  // 6. Redirect hops stay re-checked and still use a proxy.
  reset();
  plan = [respond(302, { location: "https://other.example.org/y" }),
          respond(200)];
  res = await fetchUpstream("https://api.example.com/x", {}, {
    proxyUrls: [P1],
  });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0].toString(), "https://other.example.org/y");
  assert.equal(calls[1][1].dispatcher.url, P1);
  assert.equal(hostAllowed("169.254.169.254"), false);
  console.log("ok  redirects re-checked and proxied");

  // 7. Unparseable entries are skipped; a bad-only list degrades to plain.
  reset();
  plan = [respond(200)];
  res = await fetchUpstream("https://api.example.com/x", {}, {
    proxyUrls: ["not a url", "", P1],
  });
  assert.equal(res.status, 200);
  assert.equal(calls[0][1].dispatcher.url, P1);
  reset();
  plan = [respond(200)];
  await fetchUpstream("https://api.example.com/x", {}, {
    proxyUrls: ["ftp://x", "nope"],
  });
  assert.equal("dispatcher" in calls[0][1], false);
  console.log("ok  invalid proxy entries dropped");

  // 8. Caller init is not mutated.
  reset();
  plan = [respond(200)];
  const init = { method: "GET", headers: { a: "b" } };
  await fetchUpstream("https://api.example.com/x", init, { proxyUrls: [P1] });
  assert.deepEqual(init, { method: "GET", headers: { a: "b" } });
  console.log("ok  caller init untouched");

  // 9. ckey source: a 429 invalidates the session and retries once with the
  //    next one; the caller never had to pass a list.
  reset();
  ckey = ckeyStub({
    configured: true,
    queue: ["http://u:p@1.1.1.1:1", "http://u:p@2.2.2.2:2"],
  });
  ({ fetchUpstream } = loadEgress());
  plan = [respond(429), respond(200)];
  res = await fetchUpstream("https://api.example.com/x", {});
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(ckey.invalidations, 1);
  assert.notEqual(calls[0][1].dispatcher.url, calls[1][1].dispatcher.url);
  assert.equal(calls[1][1].dispatcher.url, "http://u:p@2.2.2.2:2");
  console.log("ok  ckey 429 invalidates and retries a fresh session");

  // 10. ckey:false opts out even when the pool is configured.
  reset();
  ckey = ckeyStub({ configured: true, queue: ["http://u:p@3.3.3.3:3"] });
  ({ fetchUpstream } = loadEgress());
  plan = [respond(200)];
  await fetchUpstream("https://api.example.com/y", {}, { ckey: false });
  assert.equal("dispatcher" in calls[0][1], false);
  assert.equal(ckey.calls, 0);
  console.log("ok  ckey:false bypasses the pool");

  // 11. A streamed request body is never replayed on a retryable status.
  reset();
  ckey = ckeyStub({ configured: true, queue: ["http://u:p@4.4.4.4:4"] });
  ({ fetchUpstream } = loadEgress());
  plan = [respond(429), respond(200)];
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{}"));
      controller.close();
    },
  });
  res = await fetchUpstream("https://api.example.com/z", { method: "POST", body: stream });
  assert.equal(res.status, 429);
  assert.equal(calls.length, 1);
  console.log("ok  stream body returns the 429 without replay");

  console.log("PASS");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
