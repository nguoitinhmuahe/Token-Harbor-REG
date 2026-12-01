// ckey.vn rotating-proxy client: key round-robin, session reuse, rotation,
// refusal cooldowns, credential splitting and 429-driven invalidation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";

const HERE = new URL(".", import.meta.url).pathname;
const ROOT = path.resolve(HERE, "..");

function compile(absPath) {
  return ts.transpileModule(readFileSync(absPath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
}

let clock = 1_000_000;
class FakeDate extends Date {
  static now() {
    return clock;
  }
}

let apiCalls = [];
let apiPlan = [];

function fakeFetch(url) {
  apiCalls.push(String(url));
  const next = apiPlan.shift();
  if (!next) return Promise.reject(new Error("unexpected ckey call"));
  return Promise.resolve({
    status: 200,
    async text() {
      return JSON.stringify(next);
    },
    async json() {
      return next;
    },
  });
}

const fsStub = {
  readFileSync() {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  },
};

function loadCkey(env) {
  const context = {
    exports: {},
    process: { env: env ?? {} },
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    Date: FakeDate,
    URL,
    URLSearchParams,
    AbortSignal,
    Promise,
    fetch: (url, init) => fakeFetch(url, init),
    require(id) {
      if (id === "node:fs") return fsStub;
      if (id === "node:path") return path;
      throw new Error(`Unexpected import: ${id}`);
    },
  };
  vm.runInNewContext(compile(path.join(ROOT, "src/lib/ckey-proxy.ts")), context, {
    filename: path.join(ROOT, "src/lib/ckey-proxy.ts"),
  });
  return context.exports;
}

const session = (ip, ttl = 1800, pass = "pw") => ({
  status: 100,
  message: `proxy nay se die sau ${ttl}s`,
  proxyhttp: `${ip}:8080:user:${pass}`,
  "Nha Mang": "fpt",
  "Vi Tri": "HaNoi1",
});

function keyOf(url) {
  return new URL(url).searchParams.get("keyproxy");
}

const KEYS14 = Array.from({ length: 14 }, (_, i) => `k${i}`).join(",");

async function main() {
  // 1. No keys anywhere -> not configured, null.
  {
    clock = 1_000_000;
    const m = loadCkey({});
    assert.equal(m.ckeyConfigured(), false);
    assert.equal(await m.ckeyProxyUrl(), null);
    console.log("ok  no keys -> null");
  }

  // 2. Keys rotate round-robin; a live session is reused, not refetched.
  {
    clock = 1_000_000;
    apiCalls = [];
    apiPlan = [session("1.1.1.1"), session("2.2.2.2")];
    const m = loadCkey({ CKEY_PROXY_KEYS: KEYS14 });
    assert.equal(m.ckeyConfigured(), true);
    const a = await m.ckeyProxyUrl();
    const b = await m.ckeyProxyUrl();
    assert.equal(a, b, "live session reused");
    assert.equal(apiCalls.length, 1);
    assert.equal(keyOf(apiCalls[0]), "k0");
    console.log("ok  session reused, first key used");
  }

  // 3. Past the rotation interval the next key is used.
  {
    clock = 1_000_000;
    apiCalls = [];
    apiPlan = [session("1.1.1.1"), session("2.2.2.2"), session("3.3.3.3")];
    const m = loadCkey({ CKEY_PROXY_KEYS: KEYS14, CKEY_SESSION_SECONDS: "60" });
    await m.ckeyProxyUrl();
    clock += 61_000;
    await m.ckeyProxyUrl();
    clock += 61_000;
    await m.ckeyProxyUrl();
    assert.deepEqual(apiCalls.map(keyOf), ["k0", "k1", "k2"]);
    console.log("ok  rotation interval advances the key cursor");
  }

  // 4. Password containing colons splits from the right.
  {
    clock = 1_000_000;
    apiCalls = [];
    apiPlan = [session("4.4.4.4", 1800, "pa:ss")];
    const m = loadCkey({ CKEY_PROXY_KEYS: "k0" });
    const url = await m.ckeyProxyUrl();
    assert.equal(url, "http://user:pa%3Ass@4.4.4.4:8080");
    assert.equal(decodeURIComponent(new URL(url).password), "pa:ss");
    console.log("ok  colon-in-password kept, credentials encoded");
  }

  // 5. status "100" as a string is accepted.
  {
    clock = 1_000_000;
    apiCalls = [];
    apiPlan = [{ ...session("5.5.5.5"), status: "100" }];
    const m = loadCkey({ CKEY_PROXY_KEYS: "k0" });
    assert.equal(await m.ckeyProxyUrl(), "http://user:pw@5.5.5.5:8080");
    console.log("ok  string status accepted");
  }

  // 6. "Con Ns moi co the doi proxy" pins that key, next call uses the next.
  {
    clock = 1_000_000;
    apiCalls = [];
    apiPlan = [
      { status: 0, message: "Con 51s moi co the doi proxy" },
      session("6.6.6.6"),
    ];
    const m = loadCkey({ CKEY_PROXY_KEYS: "k0,k1" });
    const url = await m.ckeyProxyUrl();
    assert.equal(url, "http://user:pw@6.6.6.6:8080");
    assert.deepEqual(apiCalls.map(keyOf), ["k0", "k1"]);
    console.log("ok  refused key cooled down, next key used");
  }

  // 7. invalidate() forces a fresh key/session on the next call.
  {
    clock = 1_000_000;
    apiCalls = [];
    apiPlan = [session("7.7.7.7"), session("8.8.8.8")];
    const m = loadCkey({ CKEY_PROXY_KEYS: KEYS14 });
    const before = await m.ckeyProxyUrl();
    m.ckeyInvalidate();
    const after = await m.ckeyProxyUrl();
    assert.notEqual(before, after);
    assert.deepEqual(apiCalls.map(keyOf), ["k0", "k1"]);
    console.log("ok  invalidate rotates immediately");
  }

  // 8. Concurrent callers share one fetch (single-flight).
  {
    clock = 1_000_000;
    apiCalls = [];
    apiPlan = [session("9.9.9.9")];
    const m = loadCkey({ CKEY_PROXY_KEYS: KEYS14 });
    const urls = await Promise.all([
      m.ckeyProxyUrl(),
      m.ckeyProxyUrl(),
      m.ckeyProxyUrl(),
    ]);
    assert.equal(apiCalls.length, 1);
    assert.equal(new Set(urls).size, 1);
    console.log("ok  concurrent callers single-flight one key");
  }

  // 9. All keys cooling -> null rather than hammering the API.
  {
    clock = 1_000_000;
    apiCalls = [];
    apiPlan = [
      { status: 0, message: "Con 300s moi co the doi proxy" },
      { status: 0, message: "Con 300s moi co the doi proxy" },
    ];
    const m = loadCkey({ CKEY_PROXY_KEYS: "k0,k1" });
    assert.equal(await m.ckeyProxyUrl(), null);
    apiPlan = [];
    const started = apiCalls.length;
    assert.equal(await m.ckeyProxyUrl(), null);
    assert.equal(apiCalls.length, started, "cooling keys are not retried");
    console.log("ok  exhausted keys return null without extra calls");
  }

  console.log("PASS");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
