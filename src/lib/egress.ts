import { isIP } from "node:net";
import { ProxyAgent, type Dispatcher } from "undici";
import { ckeyConfigured, ckeyInvalidate, ckeyProxyUrl } from "./ckey-proxy";

// Ingest stores an arbitrary base_url and the deployment fetches it from the
// inside, so every upstream request shares this one policy: the serving routes
// and the admin probes both call it, so the two can never diverge again.
//
// IP literals are range-checked, not string-matched, so IPv4-mapped IPv6 and
// other encodings cannot smuggle a blocked target past the check. Loopback
// stays allowed because INGEST_BASE_URL legitimately defaults to 127.0.0.1
// (the co-located stream); the link-local range (cloud metadata) never is. A
// comma list in UPSTREAM_HOST_ALLOWLIST narrows it further when set.

function blockedIpLiteral(hostname: string): boolean | null {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const version = isIP(host);
  if (version === 0) return null; // a DNS name, not an IP literal
  if (version === 4) {
    const [a, b] = host.split(".").map(Number);
    return a === 0 || (a === 169 && b === 254) || a >= 224;
  }
  const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return blockedIpLiteral(mapped[1]);
  const hexMapped = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    return blockedIpLiteral(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  // Link-local fe80::/10.
  return ["fe8", "fe9", "fea", "feb"].some((prefix) => host.startsWith(prefix));
}

export function hostAllowed(hostname: string): boolean {
  const blocked = blockedIpLiteral(hostname);
  if (blocked === true) return false;
  const host = hostname.toLowerCase();
  const allow = (process.env.UPSTREAM_HOST_ALLOWLIST ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (allow.length === 0) return true;
  return allow.some((entry) => host === entry || host.endsWith(`.${entry}`));
}

export interface EgressOptions {
  /** Provider-configured egress proxies; null/empty falls through to env + ckey. */
  proxyUrls?: string[] | null;
  /** Set false to skip the ckey.vn rotating pool for this call. */
  ckey?: boolean;
}

const MAX_CACHED_ENTRIES = 500;
const MAX_ATTEMPTS = 3;

function isHttpProxy(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function cleanProxyList(values: readonly string[] | null | undefined): string[] {
  return (values ?? [])
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && isHttpProxy(entry));
}

// Explicit provider list, then UPSTREAM_PROXY_URLS, then the ckey pool.
function staticProxies(opts: EgressOptions): string[] | null {
  const explicit = cleanProxyList(opts.proxyUrls);
  if (explicit.length > 0) return explicit;
  const fromEnv = cleanProxyList(
    (process.env.UPSTREAM_PROXY_URLS ?? "").split(","),
  );
  return fromEnv.length > 0 ? fromEnv : null;
}

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  if (!map.has(key) && map.size >= MAX_CACHED_ENTRIES) map.clear();
  map.set(key, value);
}

// Constructed lazily and cached per proxy URL; a bad URL degrades to a plain
// fetch rather than failing the gateway.
const proxyAgents = new Map<string, ProxyAgent>();
const hostCursors = new Map<string, number>();

function proxyAgent(proxyUrl: string): ProxyAgent | null {
  const cached = proxyAgents.get(proxyUrl);
  if (cached) return cached;
  try {
    const agent = new ProxyAgent(proxyUrl);
    remember(proxyAgents, proxyUrl, agent);
    return agent;
  } catch {
    console.warn("[egress] proxy agent could not be created; using a direct connection");
    return null;
  }
}

function targetHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export async function fetchUpstream(
  rawUrl: string,
  init: RequestInit,
  opts: EgressOptions = {},
): Promise<Response> {
  const proxies = staticProxies(opts);
  const useCkey = proxies === null && opts.ckey !== false && ckeyConfigured();
  // A stream body cannot be replayed, so such a call gets exactly one attempt.
  const replayable = !(init.body instanceof ReadableStream);
  const host = targetHost(rawUrl);
  const start = host ? (hostCursors.get(host) ?? 0) : 0;
  if (proxies && host) remember(hostCursors, host, (start + 1) % proxies.length);

  const budget = proxies
    ? Math.min(MAX_ATTEMPTS, proxies.length)
    : useCkey
      ? 2
      : 1;

  for (let attempt = 0; attempt < budget; attempt += 1) {
    let proxyUrl: string | null = null;
    if (proxies) proxyUrl = proxies[(start + attempt) % proxies.length];
    else if (useCkey) proxyUrl = await ckeyProxyUrl();
    const dispatcher = proxyUrl ? proxyAgent(proxyUrl) : null;

    const response = await followRedirects(rawUrl, init, dispatcher);
    const retryable = response.status === 429 || response.status === 503;
    if (!retryable || !replayable || attempt + 1 >= budget) return response;

    await response.body?.cancel().catch(() => undefined);
    if (useCkey) ckeyInvalidate();
  }

  throw new Error("Upstream request failed.");
}

async function followRedirects(
  rawUrl: string,
  init: RequestInit,
  dispatcher: Dispatcher | null,
): Promise<Response> {
  let target = new URL(rawUrl);
  // Redirects are followed by hand so a benign-looking public base_url cannot
  // 302 into a blocked host; every hop is re-checked.
  for (let hop = 0; hop <= 5; hop += 1) {
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      throw new Error("Upstream URL must be http(s).");
    }
    if (!hostAllowed(target.hostname)) {
      throw new Error(`Upstream host ${target.hostname} is not allowed.`);
    }
    const request: RequestInit & { dispatcher?: Dispatcher } = {
      ...init,
      redirect: "manual",
    };
    if (dispatcher) request.dispatcher = dispatcher;
    const response = await fetch(target, request);
    const location = response.headers.get("location");
    if (location && response.status >= 300 && response.status < 400 && hop < 5) {
      await response.body?.cancel().catch(() => undefined);
      target = new URL(location, target);
      continue;
    }
    return response;
  }
  throw new Error("Too many upstream redirects.");
}

