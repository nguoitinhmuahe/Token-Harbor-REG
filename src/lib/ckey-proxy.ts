import { readFileSync } from "node:fs";
import { join } from "node:path";

// ckey.vn rotating-proxy sessions for upstream egress. The API hands back one
// live session per callback and rate-limits rotation per key ("Con 51s moi co
// the doi proxy"), so key selection is round-robin with a per-key cooldown and
// the live session is reused until its TTL runs out. Nothing here blocks: when
// every key is cooling the caller either keeps the still-live session or goes
// direct.
//
// Config: CKEY_PROXY_KEYS (comma/whitespace list) or CKEY_PROXY_KEY first, then
// .ckey_proxy.json in cwd ({ keys, key, carrier, province, whitelist }) for
// self-host/dev. Vercel has no such file, so every fs failure is swallowed.

const API = "https://ckey.vn/api/getproxyxoay";
const USER_AGENT = "TokenHarborREG/1.0";
const TTL_DEFAULT_SECONDS = 900;
const TTL_MIN_SECONDS = 60;
const TTL_MAX_SECONDS = 3600;
const COOLDOWN_DEFAULT_SECONDS = 60;
const SESSION_CAP_DEFAULT_SECONDS = 180;

interface FileConfig {
  keys?: unknown;
  key?: unknown;
  carrier?: unknown;
  province?: unknown;
  whitelist?: unknown;
}

interface ProxyConfig {
  keys: string[];
  carrier: string;
  province: string;
  whitelist: string;
}

interface LiveSession {
  url: string;
  expiresAt: number;
}

interface SessionResult {
  session: { url: string; ttlSeconds: number } | null;
  /** Seconds this key answered with before it may rotate again (0 = none). */
  cooldownSeconds: number;
}

interface CkeyPayload {
  status?: number | string;
  message?: string;
  proxyhttp?: string;
  "Nha Mang"?: string;
  "Vi Tri"?: string;
}

let fileConfig: FileConfig | null | undefined;
let live: LiveSession | null = null;
let inflight: Promise<string | null> | null = null;
let next = 0;
const cooldowns = new Map<number, number>();

function readFileConfig(): FileConfig {
  if (fileConfig !== undefined) return fileConfig ?? {};
  try {
    const raw = JSON.parse(
      readFileSync(join(process.cwd(), ".ckey_proxy.json"), "utf8"),
    ) as unknown;
    fileConfig =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as FileConfig)
        : {};
  } catch {
    fileConfig = null;
  }
  return fileConfig ?? {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function splitKeys(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[,\s]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function loadConfig(): ProxyConfig {
  const file = readFileConfig();
  let keys = splitKeys(process.env.CKEY_PROXY_KEYS);
  if (keys.length === 0) {
    keys = Array.isArray(file.keys)
      ? file.keys.map((entry) => text(entry)).filter(Boolean)
      : [];
    const single = text(process.env.CKEY_PROXY_KEY) || text(file.key);
    if (single) {
      keys = keys.filter((entry) => entry !== single);
      keys.unshift(single);
    }
  }
  const carrier =
    text(process.env.CKEY_CARRIER) || text(file.carrier) || "random";
  const province = text(process.env.CKEY_PROVINCE) || text(file.province) || "0";
  const whitelist = text(process.env.CKEY_WHITELIST) || text(file.whitelist);
  return { keys, carrier: carrier.toLowerCase(), province, whitelist };
}

export function ckeyConfigured(): boolean {
  return loadConfig().keys.length > 0;
}

function cooldownMs(): number {
  const override = Number.parseFloat(process.env.CKEY_KEY_COOLDOWN_SECONDS ?? "");
  return (Number.isFinite(override) && override > 0 ? override : COOLDOWN_DEFAULT_SECONDS) * 1000;
}

function sessionCapSeconds(rotateSeconds?: number): number {
  const override = Number.parseFloat(process.env.CKEY_SESSION_SECONDS ?? "");
  if (Number.isFinite(override) && override > 0) return override;
  if (rotateSeconds !== undefined && Number.isFinite(rotateSeconds) && rotateSeconds > 0) {
    return rotateSeconds;
  }
  return SESSION_CAP_DEFAULT_SECONDS;
}

// host:port:user:pass where the password may itself contain colons, so only
// the first two separators are structural: host, port, then user:pass split at
// the user's first colon.
function splitProxy(raw: string): { host: string; port: string; auth: string } | null {
  const head = /^([^:]+):(\d+):(.+)$/.exec(raw);
  if (!head) return null;
  const [, host, port, credentials] = head;
  const separator = credentials.indexOf(":");
  if (separator <= 0 || separator === credentials.length - 1) return null;
  const user = credentials.slice(0, separator);
  const password = credentials.slice(separator + 1);
  const authority = host.includes(":") ? `[${host}]` : host;
  return {
    host,
    port,
    auth: `${encodeURIComponent(user)}:${encodeURIComponent(password)}@${authority}:${port}`,
  };
}

function sessionTtlSeconds(message: string | undefined): number {
  const match = /(\d+)\s*s/.exec(message ?? "");
  if (!match) return TTL_DEFAULT_SECONDS;
  const seconds = Number.parseInt(match[1], 10);
  if (!Number.isFinite(seconds)) return TTL_DEFAULT_SECONDS;
  return Math.max(TTL_MIN_SECONDS, Math.min(TTL_MAX_SECONDS, seconds));
}

// "Con 51s moi co the doi proxy" pins this key for 51s.
function cooldownSecondsFrom(message: string | undefined): number {
  const match = /(\d+)\s*s/.exec(message ?? "");
  if (!match) return 0;
  const seconds = Number.parseInt(match[1], 10);
  if (!Number.isFinite(seconds)) return 0;
  return Math.max(5, Math.min(TTL_MAX_SECONDS, seconds));
}

async function fetchSession(key: string, config: ProxyConfig): Promise<SessionResult> {
  const params = new URLSearchParams({
    keyproxy: key,
    nhamang: config.carrier,
    tinhthanh: config.province,
  });
  if (config.whitelist) params.set("whitelist", config.whitelist);

  try {
    const response = await fetch(`${API}?${params.toString()}`, {
      headers: { "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(25_000),
      cache: "no-store",
    });
    const payload = (await response.json()) as CkeyPayload;
    if (String(payload.status ?? "") !== "100" || !payload.proxyhttp) {
      return {
        session: null,
        cooldownSeconds: cooldownSecondsFrom(
          typeof payload.message === "string" ? payload.message : undefined,
        ),
      };
    }
    const proxy = splitProxy(String(payload.proxyhttp));
    if (!proxy) return { session: null, cooldownSeconds: 0 };
    return {
      session: {
        url: `http://${proxy.auth}`,
        ttlSeconds: sessionTtlSeconds(payload.message),
      },
      cooldownSeconds: 0,
    };
  } catch {
    return { session: null, cooldownSeconds: 0 };
  }
}

async function acquire(rotateSeconds?: number): Promise<string | null> {
  const config = loadConfig();
  if (config.keys.length === 0) return null;

  const count = config.keys.length;
  const start = next % count;
  const defaultCooldown = cooldownMs();

  for (let offset = 0; offset < count; offset += 1) {
    const index = (start + offset) % count;
    if ((cooldowns.get(index) ?? 0) > Date.now()) continue;

    const result = await fetchSession(config.keys[index], config);
    next = (index + 1) % count;

    if (result.session) {
      const ttl = Math.max(
        1,
        Math.min(result.session.ttlSeconds, sessionCapSeconds(rotateSeconds)),
      );
      cooldowns.set(index, Date.now() + defaultCooldown);
      live = { url: result.session.url, expiresAt: Date.now() + ttl * 1000 };
      console.log(`[ckey-proxy] key #${index} served a session (${ttl}s)`);
      return live.url;
    }

    const waitMs = result.cooldownSeconds > 0
      ? result.cooldownSeconds * 1000
      : defaultCooldown;
    cooldowns.set(index, Date.now() + waitMs);
    console.warn(`[ckey-proxy] key #${index} unavailable; cooling ${Math.round(waitMs / 1000)}s`);
  }

  if (live && live.expiresAt > Date.now()) return live.url;
  return null;
}

export async function ckeyProxyUrl(opts?: { rotateSeconds?: number }): Promise<string | null> {
  if (live && live.expiresAt > Date.now()) return live.url;
  if (!ckeyConfigured()) return null;
  if (inflight) return inflight;

  const pending = acquire(opts?.rotateSeconds).finally(() => {
    if (inflight === pending) inflight = null;
  });
  inflight = pending;
  return pending;
}

export function ckeyInvalidate(): void {
  live = null;
}
