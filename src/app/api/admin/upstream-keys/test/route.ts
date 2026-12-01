import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import { fetchUpstream } from "@/lib/egress";
import { joinUrlPath } from "@/lib/gateway";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";
import type { UpstreamStatus } from "@/lib/types";

export const maxDuration = 300;

const TIMEOUT_MS = 10_000;
const CONCURRENCY = 8;
const COOLDOWN_MS = 60_000;

interface TestRow {
  id: string;
  label: string;
  base_url: string;
  api_key: string;
  quota_check_url: string | null;
  provider: { proxy_urls: string[] | null } | { proxy_urls: string[] | null }[] | null;
}

const PROBE_MODEL_FALLBACK = "gpt-4o-mini";

interface TestResult {
  id: string;
  label: string;
  status: UpstreamStatus | null;
  http_status: number | null;
  detail: string;
}

type Gate = { ok: true; userId: string } | { ok: false; res: NextResponse };

function fail(error: string, status: number): NextResponse {
  return NextResponse.json({ ok: false, error }, { status });
}

async function gate(): Promise<Gate> {
  const supabase = await createSupabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, res: fail("Sign in required.", 401) };
  if (!(await isAdmin(user.id))) {
    return { ok: false, res: fail("Admin access required.", 403) };
  }
  return { ok: true, userId: user.id };
}

// null = inconclusive (probe problem, e.g. unknown model or wrong route), the
// key's stored health must be left alone.
function classify(httpStatus: number): UpstreamStatus | null {
  if (httpStatus === 401 || httpStatus === 403) return "invalid";
  if (httpStatus === 402) return "exhausted";
  if (httpStatus === 408 || httpStatus === 429 || httpStatus >= 500) {
    return "cooldown";
  }
  if (httpStatus >= 200 && httpStatus < 300) return "healthy";
  return null;
}

// Ingest lets any secret holder store an arbitrary URL, and the probe is
// fetched from inside the deployment, so it goes through the same egress guard
// as the serving routes (src/lib/egress.ts): loopback streams are allowed, the
// link-local/metadata range is not, and UPSTREAM_HOST_ALLOWLIST narrows it.

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (;;) {
        const index = cursor++;
        if (index >= items.length) return;
        out[index] = await fn(items[index]);
      }
    },
  );
  await Promise.all(workers);
  return out;
}

async function checkKey(row: TestRow, probeModel: string): Promise<TestResult> {
  const useQuota = Boolean(row.quota_check_url);
  const url = useQuota
    ? (row.quota_check_url as string)
    : joinUrlPath(row.base_url, "chat/completions");
  const headers: Record<string, string> = {
    accept: "application/json",
    authorization: `Bearer ${row.api_key}`,
  };
  if (!useQuota) headers["content-type"] = "application/json";
  const provider = Array.isArray(row.provider) ? (row.provider[0] ?? null) : row.provider;

  let httpStatus: number | null = null;
  let detail: string;

  try {
    const res = await fetchUpstream(url, {
      method: useQuota ? "GET" : "POST",
      headers,
      body: useQuota
        ? undefined
        : JSON.stringify({
            model: probeModel,
            max_tokens: 1,
            messages: [{ role: "user", content: "ping" }],
          }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    }, { proxyUrls: provider?.proxy_urls ?? null });
    httpStatus = res.status;
    detail = `${useQuota ? "quota check" : "chat completion"} returned ${res.status}`;
  } catch (error) {
    detail =
      error instanceof Error && error.name === "TimeoutError"
        ? `timed out after ${TIMEOUT_MS / 1000}s`
        : error instanceof Error
          ? error.message
          : "network error";
  }

  const status = httpStatus === null ? "cooldown" : classify(httpStatus);
  if (status === null) detail += " (inconclusive; key unchanged)";
  return { id: row.id, label: row.label, status, http_status: httpStatus, detail };
}

export async function POST(): Promise<NextResponse> {
  const auth = await gate();
  if (!auth.ok) return auth.res;

  const db = createServiceClient();
  const { data: settingsRow } = await db
    .from("settings")
    .select("value")
    .eq("key", "models")
    .maybeSingle<{ value: unknown }>();
  const configuredModels = Array.isArray(settingsRow?.value) ? settingsRow.value : [];
  const firstModel = configuredModels.find(
    (entry): entry is { upstream_model?: string; alias?: string; active?: boolean } =>
      typeof entry === "object" &&
      entry !== null &&
      (entry as { active?: boolean }).active !== false,
  );
  const probeModel = firstModel?.upstream_model ?? firstModel?.alias ?? PROBE_MODEL_FALLBACK;

  const { data, error } = await db
    .from("upstream_keys")
    .select("id, label, base_url, api_key, quota_check_url, provider:providers (proxy_urls)")
    .eq("is_active", true)
    .order("created_at", { ascending: true })
    .returns<TestRow[]>();

  if (error) return fail(error.message, 500);

  const rows = data ?? [];
  if (rows.length === 0) {
    return NextResponse.json({
      ok: true,
      results: [],
      checked: 0,
      counts: { healthy: 0, cooldown: 0, exhausted: 0, invalid: 0, unchanged: 0 },
    });
  }

  const results = await mapLimit(rows, CONCURRENCY, async (row) => {
    const result = await checkKey(row, probeModel);
    const { error: updateError } = await db.rpc("mark_upstream_probe", {
      p_id: row.id,
      p_status: result.status,
      p_cooldown_until: result.status === "cooldown"
        ? new Date(Date.now() + COOLDOWN_MS).toISOString()
        : null,
    });
    if (updateError) {
      return { ...result, detail: `${result.detail}; status not saved: ${updateError.message}` };
    }
    return result;
  });

  const counts = {
    healthy: results.filter((r) => r.status === "healthy").length,
    cooldown: results.filter((r) => r.status === "cooldown").length,
    exhausted: results.filter((r) => r.status === "exhausted").length,
    invalid: results.filter((r) => r.status === "invalid").length,
    unchanged: results.filter((r) => r.status === null).length,
  };

  return NextResponse.json({ ok: true, results, checked: results.length, counts });
}
