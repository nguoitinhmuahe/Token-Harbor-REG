import { nativeAnthropic, chatToAnthropic, relayAnthropic } from "@/lib/anthropic-upstream";
import { randomUUID } from "node:crypto";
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
  shouldFailover,
  upstreamHeaders,
  upstreamUrl,
  type RoutedUpstream,
} from "@/lib/gateway";
import { fetchUpstream } from "@/lib/egress";
import { anthropicError, cors } from "@/lib/http";
import { priceFor, resolveModel } from "@/lib/models";
import { estimateTokens } from "@/lib/tokens";
import type { Authed } from "@/lib/gateway";
import type { ModelEntry, UpstreamKey } from "@/lib/types";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

const MAX_ATTEMPTS = 3;
const DEADLINE_MS = 270_000;
const MIN_ATTEMPT_MS = 10_000;
const HEADER_TIMEOUT_MS = 60_000;

type StopReason = "end_turn" | "tool_use" | "max_tokens";

interface AnthropicTextBlock {
  type: "text";
  text: string;
}
interface AnthropicImageSourceBase64 {
  type: "base64";
  media_type: string;
  data: string;
}
interface AnthropicImageSourceUrl {
  type: "url";
  url: string;
}
interface AnthropicImageBlock {
  type: "image";
  source: AnthropicImageSourceBase64 | AnthropicImageSourceUrl;
}
interface AnthropicToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}
interface AnthropicToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content?: unknown;
}
type AnthropicBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock;

interface AnthropicMessage {
  role?: unknown;
  content?: unknown;
}

interface AnthropicTool {
  name?: unknown;
  description?: unknown;
  input_schema?: unknown;
}

interface MessagesBody {
  model?: unknown;
  messages?: unknown;
  max_tokens?: unknown;
  system?: unknown;
  tools?: unknown;
  tool_choice?: unknown;
  stream?: unknown;
  temperature?: unknown;
  top_p?: unknown;
  stop_sequences?: unknown;
}

interface OpenAITextPart {
  type: "text";
  text: string;
}
interface OpenAIImagePart {
  type: "image_url";
  image_url: { url: string };
}
type OpenAIPart = OpenAITextPart | OpenAIImagePart;

interface OpenAIToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | OpenAIPart[] | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
}

interface UpstreamUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
}

interface UpstreamToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface UpstreamDelta {
  content?: unknown;
  tool_calls?: UpstreamToolCallDelta[];
}

interface UpstreamChoice {
  delta?: UpstreamDelta | null;
  finish_reason?: string | null;
}

interface UpstreamChunk {
  usage?: UpstreamUsage | null;
  choices?: UpstreamChoice[];
}

interface UpstreamMessageBody {
  content?: unknown;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
}

interface UpstreamPayload {
  usage?: UpstreamUsage | null;
  choices?: Array<{ message?: UpstreamMessageBody; finish_reason?: string | null }>;
}

function authError(status: number, message: string): NextResponse {
  let type = "api_error";
  if (status === 401) type = "authentication_error";
  else if (status === 403) type = "permission_error";
  else if (status === 402) type = "invalid_request_error";
  else if (status === 429) type = "rate_limit_error";
  return anthropicError(type, message, status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readCount(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

function imageUrl(block: AnthropicImageBlock): string | null {
  const source = block.source;
  if (!isRecord(source)) return null;
  if (source.type === "base64" && typeof source.media_type === "string" && typeof source.data === "string") {
    return `data:${source.media_type};base64,${source.data}`;
  }
  if (source.type === "url" && typeof source.url === "string") {
    return source.url;
  }
  return null;
}

function toolResultContent(content: unknown): string | OpenAIPart[] {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: OpenAIPart[] = [];
    let hasImage = false;
    for (const block of content) {
      if (!isRecord(block)) continue;
      if (block.type === "text" && typeof block.text === "string") {
        parts.push({ type: "text", text: block.text });
      } else if (block.type === "image") {
        const url = imageUrl(block as unknown as AnthropicImageBlock);
        if (url) {
          parts.push({ type: "image_url", image_url: { url } });
          hasImage = true;
        }
      } else {
        parts.push({ type: "text", text: JSON.stringify(block) });
      }
    }
    if (!hasImage) return parts.map((part) => (part.type === "text" ? part.text : "")).join("\n");
    return parts;
  }
  if (content === null || content === undefined) return "";
  try {
    return JSON.stringify(content);
  } catch {
    return "";
  }
}

function toolUseArguments(input: unknown): string {
  try {
    return JSON.stringify(input ?? {});
  } catch {
    return "{}";
  }
}

function parseArguments(raw: string | undefined): unknown {
  if (!raw || raw.trim() === "") return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
}

function asBlocks(content: unknown): AnthropicBlock[] {
  if (!Array.isArray(content)) return [];
  const blocks: AnthropicBlock[] = [];
  for (const raw of content) {
    if (!isRecord(raw) || typeof raw.type !== "string") continue;
    blocks.push(raw as unknown as AnthropicBlock);
  }
  return blocks;
}

function systemText(system: unknown): string | null {
  if (typeof system === "string") return system;
  if (Array.isArray(system)) {
    const parts: string[] = [];
    for (const block of system) {
      if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      }
    }
    return parts.length > 0 ? parts.join("\n\n") : null;
  }
  return null;
}

function translateUserMessage(content: unknown, out: OpenAIMessage[]): void {
  if (typeof content === "string") {
    out.push({ role: "user", content });
    return;
  }
  const toolMessages: OpenAIMessage[] = [];
  const parts: OpenAIPart[] = [];
  for (const block of asBlocks(content)) {
    if (block.type === "text") {
      parts.push({ type: "text", text: block.text });
    } else if (block.type === "image") {
      const url = imageUrl(block);
      if (url) parts.push({ type: "image_url", image_url: { url } });
    } else if (block.type === "tool_result") {
      toolMessages.push({
        role: "tool",
        tool_call_id: block.tool_use_id,
        content: toolResultContent(block.content),
      });
    } else if (block.type === "tool_use") {
      parts.push({ type: "text", text: `[tool ${block.name}] ${toolUseArguments(block.input)}` });
    }
  }
  out.push(...toolMessages);
  if (parts.length > 0) out.push({ role: "user", content: parts });
}

function translateAssistantMessage(content: unknown, out: OpenAIMessage[]): void {
  if (typeof content === "string") {
    out.push({ role: "assistant", content });
    return;
  }
  const parts: OpenAIPart[] = [];
  const toolCalls: OpenAIToolCall[] = [];
  for (const block of asBlocks(content)) {
    if (block.type === "text") {
      parts.push({ type: "text", text: block.text });
    } else if (block.type === "tool_use") {
      toolCalls.push({
        id: block.id,
        type: "function",
        function: { name: block.name, arguments: toolUseArguments(block.input) },
      });
    } else if (block.type === "tool_result") {
      const resultContent = toolResultContent(block.content);
      const text =
        typeof resultContent === "string"
          ? resultContent
          : resultContent.map((part) => (part.type === "text" ? part.text : "[image]")).join("\n");
      parts.push({ type: "text", text });
    } else if (block.type === "image") {
      const url = imageUrl(block);
      if (url) parts.push({ type: "image_url", image_url: { url } });
    }
  }
  const message: OpenAIMessage = {
    role: "assistant",
    content: toolCalls.length > 0 && parts.length === 0 ? null : parts,
  };
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  out.push(message);
}

function buildUpstreamMessages(body: MessagesBody): OpenAIMessage[] {
  const out: OpenAIMessage[] = [];
  const system = systemText(body.system);
  if (system) out.push({ role: "system", content: system });
  const messages = Array.isArray(body.messages) ? (body.messages as AnthropicMessage[]) : [];
  for (const message of messages) {
    if (message.role === "assistant") translateAssistantMessage(message.content, out);
    else translateUserMessage(message.content, out);
  }
  return out;
}

function buildUpstreamTools(tools: unknown): unknown[] | null {
  if (!Array.isArray(tools)) return null;
  const mapped: unknown[] = [];
  for (const tool of tools as AnthropicTool[]) {
    if (!isRecord(tool) || typeof tool.name !== "string") continue;
    mapped.push({
      type: "function",
      function: {
        name: tool.name,
        description: typeof tool.description === "string" ? tool.description : undefined,
        parameters: isRecord(tool.input_schema)
          ? tool.input_schema
          : { type: "object", properties: {} },
      },
    });
  }
  return mapped.length > 0 ? mapped : null;
}

function upstreamErrorType(status: number): string {
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 402 || status === 400 || status === 422) return "invalid_request_error";
  if (status === 404) return "not_found_error";
  if (status === 429) return "rate_limit_error";
  if (status >= 500) return "api_error";
  return "api_error";
}

function newMessageId(): string {
  return `msg_${randomUUID().replace(/-/g, "")}`;
}

function buildToolChoice(choice: unknown): unknown {
  if (!isRecord(choice)) return undefined;
  if (choice.type === "auto") return "auto";
  if (choice.type === "any") return "required";
  if (choice.type === "none") return "none";
  if (choice.type === "tool" && typeof choice.name === "string") {
    return { type: "function", function: { name: choice.name } };
  }
  return undefined;
}

function estimateMessageTokens(messages: OpenAIMessage[]): number {
  return messages.reduce<number>((sum, message) => sum + estimateTokens(message), 0);
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: cors() });
}

export async function POST(req: Request): Promise<Response> {
  const startedAt = Date.now();

  const authResult = await authenticate(req);
  if (!authResult.ok) {
    return authError(authResult.status, authResult.message);
  }
  const auth: Authed = authResult.auth;

  if (!(await enforceRpm(auth.db, auth.key))) {
    const limited = anthropicError(
      "rate_limit_error",
      `Rate limit reached for this key (${auth.key.rpm_limit} requests per minute).`,
      429,
    );
    limited.headers.set("Retry-After", "60");
    return limited;
  }

  let body: MessagesBody;
  try {
    body = (await req.json()) as MessagesBody;
  } catch {
    return anthropicError("invalid_request_error", "Request body must be valid JSON.", 400);
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return anthropicError("invalid_request_error", "Request body must be a JSON object.", 400);
  }

  if (typeof body.model !== "string" || body.model.trim() === "") {
    return anthropicError("invalid_request_error", "Missing required field: model.", 400);
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return anthropicError("invalid_request_error", "Missing required field: messages.", 400);
  }
  if (typeof body.max_tokens !== "number" || !Number.isFinite(body.max_tokens) || body.max_tokens <= 0) {
    return anthropicError("invalid_request_error", "Missing required field: max_tokens.", 400);
  }

  if (body.messages.some((message) =>
    typeof message !== "object" || message === null || Array.isArray(message) ||
    typeof (message as Record<string, unknown>).role !== "string"
  )) {
    return anthropicError("invalid_request_error", "Each message must be an object with a role.", 400);
  }

  const model = await resolveModel(body.model);
  if (!model) {
    return anthropicError(
      "not_found_error",
      `The model '${body.model}' does not exist or is not available.`,
      404,
    );
  }

  const stream = body.stream === true;
  const upstreamMessages = buildUpstreamMessages(body);
  const promptTokens = estimateMessageTokens(upstreamMessages);
  const tools = buildUpstreamTools(body.tools);

  const payload: Record<string, unknown> = {
    model: model.upstream_model,
    messages: upstreamMessages,
    max_tokens: Math.floor(body.max_tokens),
    stream,
  };
  if (typeof body.temperature === "number") payload.temperature = body.temperature;
  if (typeof body.top_p === "number") payload.top_p = body.top_p;
  if (Array.isArray(body.stop_sequences)) payload.stop = body.stop_sequences;
  if (tools) payload.tools = tools;
  const toolChoice = buildToolChoice(body.tool_choice);
  const choiceRecord = isRecord(body.tool_choice) ? body.tool_choice : null;
  if (tools && toolChoice !== undefined) payload.tool_choice = toolChoice;
  if (tools && choiceRecord?.disable_parallel_tool_use === true) {
    payload.parallel_tool_calls = false;
  }
  if (stream) payload.stream_options = { include_usage: true };

  const excluded = new Set<string>();
  let lastStatus = 0;
  let lastBody = "";
  let lastUpstream: RoutedUpstream | null = null;
  const deadline = startedAt + DEADLINE_MS;
  const route = {
    providerId: model.provider_id ?? null,
    keyId: model.upstream_key_id ?? null,
  };

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (req.signal.aborted) return anthropicError("invalid_request_error", "Request cancelled.", 499);
    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) break;
    const upstream = await pickUpstream(excluded, route);
    if (!upstream) break;
    excluded.add(upstream.id);
    lastUpstream = upstream;
    const native = nativeAnthropic(upstream);
    let requestPayload: Record<string, unknown> = payload;
    if (native) {
      requestPayload = { ...body, model: model.upstream_model, stream };
    }
    await bumpUpstream(upstream.id);

    // Headers-only timeout; the SSE body may outlive it.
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
      if (req.signal.aborted) return anthropicError("invalid_request_error", "Request cancelled.", 499);
      lastStatus = 0;
      lastBody = "Upstream request failed.";
      await markUpstreamFailure(upstream.id, 0);
      continue;
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok && shouldFailover(response.status)) {
      lastStatus = response.status;
      lastBody = await response.text().catch(() => "");
      cleanup();
      await markUpstreamFailure(upstream.id, response.status);
      continue;
    }

    if (native) {
      return relayAnthropic({ response, cleanup, upstream, model, auth, startedAt,
        promptTokens, chat: false }, stream);
    }

    if (stream && response.ok && response.body) {
      return streamResponse({
        response,
        cleanup,
        upstream,
        model,
        promptTokens,
        startedAt,
        auth,
      });
    }

    try {
      return await relayJsonResponse({
        response,
        upstream,
        model,
        promptTokens,
        startedAt,
        auth,
      });
    } finally {
      cleanup();
    }
  }

  let message = "No upstream provider could serve this request.";
  // No attempt was made: the pool had no eligible key, so report the key state
  // instead of the bare fallback.
  if (excluded.size === 0) message = await noUpstreamReason(route);
  if (lastBody) {
    try {
      const parsed = JSON.parse(lastBody) as { error?: { message?: unknown } };
      if (typeof parsed.error?.message === "string") message = parsed.error.message;
    } catch {
      if (lastBody.length > 0 && lastBody.length < 500) message = lastBody;
    }
  }
  if (lastStatus === 0) return anthropicError("api_error", message, 502);
  const out = anthropicError(upstreamErrorType(lastStatus), message, lastStatus >= 500 ? 502 : lastStatus);
  if (lastUpstream) out.headers.set("x-upstream-attempts", String(excluded.size));
  return out;
}

interface RelayContext {
  response: Response;
  upstream: UpstreamKey;
  model: ModelEntry;
  promptTokens: number;
  startedAt: number;
  auth: Authed;
}

function buildContentBlocks(payload: UpstreamPayload | null): AnthropicBlock[] {
  const message = payload?.choices?.[0]?.message;
  if (!message) return [];
  const blocks: AnthropicBlock[] = [];
  if (typeof message.content === "string" && message.content.length > 0) {
    blocks.push({ type: "text", text: message.content });
  }
  for (const call of message.tool_calls ?? []) {
    blocks.push({
      type: "tool_use",
      id: call.id ?? `toolu_${randomUUID().replace(/-/g, "")}`,
      name: call.function?.name ?? "",
      input: parseArguments(call.function?.arguments),
    });
  }
  return blocks;
}

function mapStopReason(finishReason: string | null | undefined, hasTools: boolean): StopReason {
  if (finishReason === "length") return "max_tokens";
  if (hasTools) return "tool_use";
  if (finishReason === "tool_calls" || finishReason === "function_call") return "tool_use";
  return "end_turn";
}

async function relayJsonResponse(ctx: RelayContext): Promise<Response> {
  if (!ctx.response.ok) {
    const raw = await ctx.response.text().catch(() => "");
    let message = "Upstream provider returned an error.";
    try {
      const parsed = JSON.parse(raw) as { error?: { message?: unknown } };
      if (typeof parsed.error?.message === "string") message = parsed.error.message;
    } catch {
      if (raw.length > 0 && raw.length < 500) message = raw;
    }
    await recordUsage({
      auth: ctx.auth,
      upstreamId: ctx.upstream.id,
      endpoint: "anthropic",
      model: ctx.model.alias,
      promptTokens: 0,
      completionTokens: 0,
      credits: 0,
      statusCode: ctx.response.status,
      latencyMs: Date.now() - ctx.startedAt,
    });
    return anthropicError(upstreamErrorType(ctx.response.status), message, ctx.response.status);
  }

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

  if (payload === null) {
    await recordUsage({
      auth: ctx.auth,
      upstreamId: ctx.upstream.id,
      endpoint: "anthropic",
      model: ctx.model.alias,
      promptTokens: 0,
      completionTokens: 0,
      credits: 0,
      statusCode: 502,
      latencyMs: Date.now() - ctx.startedAt,
    });
    return anthropicError("api_error", "Upstream returned an unreadable body.", 502);
  }

  const latencyMs = Date.now() - ctx.startedAt;
  const content = buildContentBlocks(payload);
  const completionEstimate = content.reduce<number>((sum, block) => {
    if (block.type === "text") return sum + estimateTokens(block.text);
    if (block.type === "tool_use") return sum + estimateTokens(block.input);
    return sum + 0;
  }, 0);
  const completionTokens = readCount(payload?.usage?.completion_tokens, completionEstimate);
  const promptCount = readCount(payload?.usage?.prompt_tokens, ctx.promptTokens);
  const credits = priceFor(ctx.model, promptCount, completionTokens);
  const hasTools = content.some((block) => block.type === "tool_use");
  const stopReason = mapStopReason(payload?.choices?.[0]?.finish_reason, hasTools);

  await markUpstreamSuccess(ctx.upstream.id);
  await recordUsage({
    auth: ctx.auth,
    upstreamId: ctx.upstream.id,
    endpoint: "anthropic",
    model: ctx.model.alias,
    promptTokens: promptCount,
    completionTokens,
    credits,
    statusCode: 200,
    latencyMs,
  });

  const headers = new Headers(cors());
  const requestId = ctx.response.headers.get("x-request-id");
  if (requestId) headers.set("x-request-id", requestId);

  return NextResponse.json(
    {
      id: newMessageId(),
      type: "message",
      role: "assistant",
      model: ctx.model.alias,
      content,
      stop_reason: stopReason,
      stop_sequence: null,
      usage: { input_tokens: promptCount, output_tokens: completionTokens },
    },
    { status: 200, headers },
  );
}

interface StreamContext {
  cleanup: () => void;
  response: Response;
  upstream: UpstreamKey;
  model: ModelEntry;
  promptTokens: number;
  startedAt: number;
  auth: Authed;
}

function streamResponse(ctx: StreamContext): Response {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";
  let textIndex: number | null = null;
  let anyBlock = false;
  let sealed = false;
  let settled = false;
  let nextIndex = 0;
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let inputTokens = ctx.promptTokens;
  let outputTokens = 0;
  let completionChars = 0;
  let sawPromptUsage = false;
  let sawCompletionUsage = false;
  let sawTool = false;
  let finishReason: string | null = null;
  const toolBlocks = new Map<number, number>();

  function emit(event: string, data: unknown): void {
    if (!controller) return;
    try {
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    } catch {
      // consumer already cancelled; billing still runs in settle()
    }
  }

  function consumeLine(line: string): void {
    if (sealed) return;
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
        inputTokens = Math.max(0, Math.floor(chunk.usage.prompt_tokens));
        sawPromptUsage = true;
      }
      if (typeof chunk.usage.completion_tokens === "number" && Number.isFinite(chunk.usage.completion_tokens) && chunk.usage.completion_tokens >= 0) {
        outputTokens = Math.max(0, Math.floor(chunk.usage.completion_tokens));
        sawCompletionUsage = true;
      }
    }

    for (const choice of chunk.choices ?? []) {
      const delta = choice.delta;
      if (delta) {
        if (typeof delta.content === "string" && delta.content.length > 0) {
          if (textIndex === null) {
            textIndex = nextIndex;
            nextIndex += 1;
            emit("content_block_start", {
              type: "content_block_start",
              index: textIndex,
              content_block: { type: "text", text: "" },
            });
            anyBlock = true;
          }
          completionChars += delta.content.length;
          emit("content_block_delta", {
            type: "content_block_delta",
            index: textIndex,
            delta: { type: "text_delta", text: delta.content },
          });
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const call of delta.tool_calls) {
            const openaiIndex = typeof call.index === "number" ? call.index : 0;
            let anthropicIndex = toolBlocks.get(openaiIndex);
            if (anthropicIndex === undefined) {
              if (textIndex !== null) {
                emit("content_block_stop", { type: "content_block_stop", index: textIndex });
                textIndex = null;
              }
              anthropicIndex = nextIndex;
              nextIndex += 1;
              toolBlocks.set(openaiIndex, anthropicIndex);
              sawTool = true;
              anyBlock = true;
              emit("content_block_start", {
                type: "content_block_start",
                index: anthropicIndex,
                content_block: {
                  type: "tool_use",
                  id: call.id ?? `toolu_${randomUUID().replace(/-/g, "")}`,
                  name: call.function?.name ?? "",
                  input: {},
                },
              });
            }
            const args = call.function?.arguments;
            if (typeof args === "string" && args.length > 0) {
              completionChars += args.length;
              emit("content_block_delta", {
                type: "content_block_delta",
                index: anthropicIndex,
                delta: { type: "input_json_delta", partial_json: args },
              });
            }
          }
        }
      }
      if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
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

  // Runs on clean EOF, upstream error and consumer cancel alike. A
  // TransformStream flush only fires on clean EOF, which would leave every
  // aborted or broken stream unbilled and without a terminal SSE event.
  async function settle(): Promise<void> {
    if (settled) return;
    settled = true;
    ctx.cleanup();
    if (buffer.length > 0) consumeLine(buffer.replace(/\r$/, ""));

    if (!anyBlock) {
      emit("content_block_start", {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      });
      emit("content_block_stop", { type: "content_block_stop", index: 0 });
    } else if (textIndex !== null) {
      emit("content_block_stop", { type: "content_block_stop", index: textIndex });
      textIndex = null;
    }
    for (const index of [...toolBlocks.values()].sort((a, b) => a - b)) {
      emit("content_block_stop", { type: "content_block_stop", index });
    }

    const stopReason: StopReason =
      finishReason === "length" ? "max_tokens" : sawTool ? "tool_use" : "end_turn";
    const resolvedInput = sawPromptUsage ? inputTokens : ctx.promptTokens;
    const resolvedOutput = sawCompletionUsage ? outputTokens : Math.ceil(completionChars / 4);

    emit("message_delta", {
      type: "message_delta",
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: resolvedOutput },
    });
    emit("message_stop", { type: "message_stop" });
    sealed = true;

    await markUpstreamSuccess(ctx.upstream.id).catch(() => undefined);
    await recordUsage({
      auth: ctx.auth,
      upstreamId: ctx.upstream.id,
      endpoint: "anthropic",
      model: ctx.model.alias,
      promptTokens: resolvedInput,
      completionTokens: resolvedOutput,
      credits: priceFor(ctx.model, resolvedInput, resolvedOutput),
      statusCode: 200,
      latencyMs: Date.now() - ctx.startedAt,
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
    return new Response(null, { status: 200, headers });
  }

  const reader = upstreamBody.getReader();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      emit("message_start", {
        type: "message_start",
        message: {
          id: newMessageId(),
          type: "message",
          role: "assistant",
          model: ctx.model.alias,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: ctx.promptTokens, output_tokens: 0 },
        },
      });
    },
    async pull(c) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          await settle();
          c.close();
          return;
        }
        feed(value);
      } catch (err) {
        await settle();
        sealed = true;
        c.error(err);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
      await settle();
    },
  });

  return new Response(body, { status: 200, headers });
}
