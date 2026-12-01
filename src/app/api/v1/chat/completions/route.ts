import { nativeAnthropic, chatToAnthropic, relayAnthropic } from "@/lib/anthropic-upstream";
import { NextResponse } from "next/server";
import {
  authenticate,
  bumpUpstream,
  enforceRpm,
  markUpstreamFailure,
  markUpstreamSuccess,
  noUpstreamReason,
  pickUpstream,
  recordUsage,
  upstreamHeaders,
  upstreamUrl,
  type RoutedUpstream,
} from "@/lib/gateway";
import { fetchUpstream } from "@/lib/egress";
import { cors, jsonError } from "@/lib/http";
import { priceFor, resolveModel } from "@/lib/models";
import { estimateMessageTokens, estimateTokens } from "@/lib/tokens";
import type { Authed } from "@/lib/gateway";
import type { ModelEntry, UpstreamKey } from "@/lib/types";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

const MAX_ATTEMPTS = 3;
const DEADLINE_MS = 270_000;
const MIN_ATTEMPT_MS = 10_000;
const HEADER_TIMEOUT_MS = 60_000;

interface ChatBody {
  model?: unknown;
  messages?: unknown[];
  stream?: unknown;
  temperature?: unknown;
  max_tokens?: unknown;
  max_completion_tokens?: unknown;
  stream_options?: unknown;
  [key: string]: unknown;
}

interface UpstreamUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
}

interface UpstreamChunk {
  usage?: UpstreamUsage | null;
  choices?: Array<{
    delta?: {
      content?: unknown;
      tool_calls?: Array<{ function?: { name?: unknown; arguments?: unknown } | null }> | null;
    } | null;
  }>;
}

interface UpstreamPayload {
  usage?: UpstreamUsage | null;
  choices?: Array<{ message?: { content?: unknown } | null }>;
  error?: { message?: unknown } | null;
}

function failoverStatus(status: number): boolean {
  return status === 429 || status === 401 || status === 403 || status === 402 || status >= 500;
}

function completionEstimate(payload: UpstreamPayload): number {
  const choices = payload.choices ?? [];
  return choices.reduce<number>(
    (sum, choice) => sum + estimateTokens(choice.message?.content),
    0,
  );
}

function readCount(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: cors() });
}

export async function POST(req: Request): Promise<Response> {
  const startedAt = Date.now();

  const authResult = await authenticate(req);
  if (!authResult.ok) {
    return jsonError(authResult.type, authResult.message, authResult.status);
  }
  const { auth } = authResult;

  if (!(await enforceRpm(auth.db, auth.key))) {
    const limited = jsonError(
      "rate_limit_exceeded",
      `Rate limit reached for this key (${auth.key.rpm_limit} requests per minute).`,
      429,
    );
    limited.headers.set("Retry-After", "60");
    return limited;
  }

  let body: ChatBody;
  try {
    body = (await req.json()) as ChatBody;
  } catch {
    return jsonError(
      "invalid_request_error",
      "Request body must be valid JSON.",
      400,
    );
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return jsonError("invalid_request_error", "Request body must be a JSON object.", 400);
  }

  if (typeof body.model !== "string" || body.model.trim() === "") {
    return jsonError(
      "invalid_request_error",
      "Missing required field: model.",
      400,
    );
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return jsonError(
      "invalid_request_error",
      "Missing required field: messages.",
      400,
    );
  }

  if (body.messages.some((message) =>
    typeof message !== "object" || message === null || Array.isArray(message) ||
    typeof (message as Record<string, unknown>).role !== "string"
  )) {
    return jsonError("invalid_request_error", "Each message must be an object with a role.", 400);
  }

  const model = await resolveModel(body.model);
  if (!model) {
    return jsonError(
      "model_not_found",
      `The model '${body.model}' does not exist or is not available.`,
      404,
    );
  }

  const stream = body.stream === true;
  const payload: Record<string, unknown> = {
    ...body,
    model: model.upstream_model,
    stream,
  };
  if (stream) {
    const extra =
      typeof body.stream_options === "object" && body.stream_options !== null
        ? (body.stream_options as Record<string, unknown>)
        : {};
    payload.stream_options = { ...extra, include_usage: true };
  } else {
    delete payload.stream_options;
  }

  const excluded = new Set<string>();
  let lastStatus = 0;
  let lastBody = "";
  let lastUpstream: RoutedUpstream | null = null;
  // Leave room inside maxDuration for failover attempts and the JSON error reply.
  const deadline = startedAt + DEADLINE_MS;
  const route = {
    providerId: model.provider_id ?? null,
    keyId: model.upstream_key_id ?? null,
  };

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (req.signal.aborted) return jsonError("invalid_request_error", "Request cancelled.", 499);
    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) break;
    const upstream = await pickUpstream(excluded, route);
    if (!upstream) break;
    excluded.add(upstream.id);
    lastUpstream = upstream;
    const native = nativeAnthropic(upstream);
    let requestPayload: Record<string, unknown> = payload;
    if (native) {
      try { requestPayload = chatToAnthropic(body, model.upstream_model); }
      catch (error) { return jsonError("invalid_request_error", error instanceof Error ? error.message : "Unsupported request.", 400); }
    }
    await bumpUpstream(upstream.id);

    // Timeout covers time-to-headers only: a long SSE body must not be cut
    // off mid-stream. Client aborts keep flowing through to the upstream.
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Math.min(HEADER_TIMEOUT_MS, remaining - 2_000),
    );
    const forwardAbort = () => controller.abort();
    req.signal.addEventListener("abort", forwardAbort, { once: true });
    if (req.signal.aborted) controller.abort();
    const cleanup = () => req.signal.removeEventListener("abort", forwardAbort);

    let response: Response;
    try {
      response = await fetchUpstream(upstreamUrl(upstream, "chat/completions"), {
        method: "POST",
        headers: { ...upstreamHeaders(upstream, native ? "anthropic" : "openai"),
          ...(native ? { accept: stream ? "text/event-stream" : "application/json", ...(req.headers.get("anthropic-beta") ? { "anthropic-beta": req.headers.get("anthropic-beta")! } : {}) } : {}) },
        body: JSON.stringify(requestPayload),
        signal: controller.signal,
        cache: "no-store",
      }, { proxyUrls: upstream.provider?.proxy_urls ?? null });
    } catch {
      cleanup();
      if (req.signal.aborted) return jsonError("invalid_request_error", "Request cancelled.", 499);
      lastStatus = 0;
      lastBody = "Upstream request failed.";
      await markUpstreamFailure(upstream.id, 0);
      continue;
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok && failoverStatus(response.status)) {
      lastStatus = response.status;
      lastBody = await response.text().catch(() => "");
      cleanup();
      await markUpstreamFailure(upstream.id, response.status);
      continue;
    }

    if (native) {
      return relayAnthropic({ response, cleanup, upstream, model, auth, startedAt,
        promptTokens: estimateMessageTokens(body.messages), chat: true,
        includeUsage: (body.stream_options as { include_usage?: boolean } | undefined)?.include_usage === true }, stream);
    }

    if (stream && response.ok && response.body) {
      return streamResponse({
        response,
        cleanup,
        upstream,
        model,
        promptTokens: estimateMessageTokens(body.messages),
        startedAt,
        auth,
      });
    }

    try {
      return await relayJsonResponse({
        response,
        upstream,
        model,
        messages: body.messages,
        startedAt,
        auth,
      });
    } finally {
      cleanup();
    }
  }

  const status = lastStatus === 0 ? 502 : lastStatus;
  let message = "No upstream provider could serve this request.";
  // No attempt was made: the pool had no eligible key, so there is no upstream
  // error to relay. Report the key state instead of the bare fallback.
  if (excluded.size === 0) message = await noUpstreamReason(route);
  if (lastBody) {
    try {
      const parsed = JSON.parse(lastBody) as { error?: { message?: unknown } };
      if (typeof parsed.error?.message === "string") message = parsed.error.message;
    } catch {
      if (lastBody.length > 0 && lastBody.length < 500) message = lastBody;
    }
  }
  if (lastUpstream && status !== 0) {
    const headers = new Headers(cors());
    headers.set("x-upstream-attempts", String(excluded.size));
    return NextResponse.json(
      { error: { message, type: "upstream_error", code: "upstream_error" } },
      { status: status >= 500 ? 502 : status, headers },
    );
  }
  return jsonError("upstream_unavailable", message, status);
}

interface RelayContext {
  response: Response;
  upstream: UpstreamKey;
  model: ModelEntry;
  messages: unknown[];
  startedAt: number;
  auth: Authed;
}

async function relayJsonResponse(ctx: RelayContext): Promise<Response> {
  let payload: UpstreamPayload | null = null;
  try {
    const parsed: unknown = await ctx.response.json();
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      payload = parsed as UpstreamPayload;
      if (ctx.response.ok && (!Array.isArray(payload.choices) || !payload.choices[0]?.message)) {
        payload = null;
      }
    }
  } catch {
    payload = null;
  }

  const latencyMs = Date.now() - ctx.startedAt;
  const billable = ctx.response.ok && payload !== null;
  const promptTokens = billable
    ? readCount(payload?.usage?.prompt_tokens, estimateMessageTokens(ctx.messages))
    : 0;
  const completionTokens = billable
    ? readCount(payload?.usage?.completion_tokens, completionEstimate(payload as UpstreamPayload))
    : 0;
  const credits = billable ? priceFor(ctx.model, promptTokens, completionTokens) : 0;

  if (billable) {
    await markUpstreamSuccess(ctx.upstream.id);
  }
  await recordUsage({
    auth: ctx.auth,
    upstreamId: ctx.upstream.id,
    endpoint: "openai",
    model: ctx.model.alias,
    promptTokens,
    completionTokens,
    credits,
    statusCode: ctx.response.ok && !billable ? 502 : ctx.response.status,
    latencyMs,
  });

  const headers = new Headers(cors());
  const upstreamId = ctx.response.headers.get("x-request-id");
  if (upstreamId) headers.set("x-request-id", upstreamId);

  if (!billable) {
    const upstreamMessage = payload?.error?.message;
    const message =
      typeof upstreamMessage === "string"
        ? upstreamMessage
        : ctx.response.ok
          ? "Upstream returned an unreadable body."
          : "Upstream provider returned an error.";
    return NextResponse.json(
      { error: { message, type: "upstream_error", code: "upstream_error" } },
      { status: ctx.response.ok ? 502 : ctx.response.status, headers },
    );
  }

  return NextResponse.json(payload ?? {}, {
    status: ctx.response.status,
    headers,
  });
}

interface StreamContext {
  cleanup: () => void;
  response: Response;
  upstream: UpstreamKey;
  model: ModelEntry;
  promptTokens: number;
  startedAt: number;
  auth: RelayContext["auth"];
}

function streamResponse(ctx: StreamContext): Response {
  const decoder = new TextDecoder();
  let buffer = "";
  let promptTokens = 0;
  let completionTokens = 0;
  let completionChars = 0;
  let sawPromptUsage = false;
  let sawCompletionUsage = false;
  let settled = false;

  function consumeLine(line: string): void {
    if (!line.startsWith("data:")) return;
    const raw = line.slice(5).trim();
    if (raw === "" || raw === "[DONE]") return;
    let chunk: UpstreamChunk;
    try {
      chunk = JSON.parse(raw) as UpstreamChunk;
    } catch {
      return;
    }
    if (chunk.usage && typeof chunk.usage === "object") {
      if (typeof chunk.usage.prompt_tokens === "number" && Number.isFinite(chunk.usage.prompt_tokens) && chunk.usage.prompt_tokens >= 0) {
        promptTokens = Math.max(0, Math.floor(chunk.usage.prompt_tokens));
        sawPromptUsage = true;
      }
      if (typeof chunk.usage.completion_tokens === "number" && Number.isFinite(chunk.usage.completion_tokens) && chunk.usage.completion_tokens >= 0) {
        completionTokens = Math.max(0, Math.floor(chunk.usage.completion_tokens));
        sawCompletionUsage = true;
      }
    }
    for (const choice of chunk.choices ?? []) {
      if (typeof choice.delta?.content === "string") {
        completionChars += choice.delta.content.length;
      }
      for (const call of choice.delta?.tool_calls ?? []) {
        if (typeof call.function?.name === "string") {
          completionChars += call.function.name.length;
        }
        if (typeof call.function?.arguments === "string") {
          completionChars += call.function.arguments.length;
        }
      }
    }
  }

  function feed(chunk: Uint8Array): void {
    buffer += decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      consumeLine(buffer.slice(0, newline).replace(/\r$/, ""));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }

  // Billing runs here, not in a TransformStream flush: flush is skipped when
  // the consumer cancels (client disconnect) or the source errors mid-stream.
  async function settle(): Promise<void> {
    if (settled) return;
    settled = true;
    ctx.cleanup();
    if (buffer.length > 0) consumeLine(buffer.replace(/\r$/, ""));
    const latencyMs = Date.now() - ctx.startedAt;
    const resolvedPrompt = sawPromptUsage ? promptTokens : ctx.promptTokens;
    const resolvedCompletion = sawCompletionUsage
      ? completionTokens
      : Math.ceil(completionChars / 4);
    const credits = priceFor(ctx.model, resolvedPrompt, resolvedCompletion);
    await markUpstreamSuccess(ctx.upstream.id).catch(() => undefined);
    await recordUsage({
      auth: ctx.auth,
      upstreamId: ctx.upstream.id,
      endpoint: "openai",
      model: ctx.model.alias,
      promptTokens: resolvedPrompt,
      completionTokens: resolvedCompletion,
      credits,
      statusCode: 200,
      latencyMs,
    }).catch(() => undefined);
  }

  const headers: Record<string, string> = {
    ...cors(),
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
    "X-Accel-Buffering": "no",
  };

  const upstreamBody = ctx.response.body;
  if (!upstreamBody) {
    return new Response(null, { status: ctx.response.status, headers });
  }

  const reader = upstreamBody.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          await settle();
          controller.close();
          return;
        }
        controller.enqueue(value);
        feed(value);
      } catch (err) {
        await settle();
        controller.error(err);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
      await settle();
    },
  });

  return new Response(body, { status: ctx.response.status, headers });
}
