import { markUpstreamSuccess, recordUsage, type Authed, type RoutedUpstream } from "@/lib/gateway";
import { cors } from "@/lib/http";
import { priceFor } from "@/lib/models";
import { estimateTokens } from "@/lib/tokens";
import type { ModelEntry } from "@/lib/types";

type Obj = Record<string, any>;
const object = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
function keys(value: Obj, allowed: string[]): void {
  for (const key of Object.keys(value)) requireValue(allowed.includes(key), `Unsupported field for Anthropic upstream: ${key}.`);
}
export function nativeAnthropic(upstream: RoutedUpstream): boolean {
  return /\/messages\/?$/.test(upstream.provider?.chat_path ?? "");
}

// Only convert the common Chat surface; reject anything we cannot represent.
export function chatToAnthropic(body: Obj, model: string): Obj {
  keys(body, ["model", "messages", "stream", "stream_options", "max_tokens", "max_completion_tokens", "temperature", "top_p", "stop", "tools", "tool_choice", "parallel_tool_calls", "n"]);
  requireValue(body.n === undefined || body.n === 1, "Anthropic upstream supports n=1 only.");
  if (body.stream_options !== undefined) {
    requireValue(object(body.stream_options), "Invalid stream_options.");
    keys(body.stream_options, ["include_usage"]);
  }
  requireValue(body.max_tokens === undefined || body.max_completion_tokens === undefined, "Specify only one token limit.");
  const limit = body.max_completion_tokens ?? body.max_tokens ?? 4096;
  requireValue(Number.isInteger(limit) && limit > 0, "Token limit must be a positive integer.");
  const messages: Obj[] = [];
  const system: Obj[] = [];
  function content(value: unknown): Obj[] {
    if (typeof value === "string") return [{ type: "text", text: value }];
    requireValue(Array.isArray(value), "Message content must be text or supported content parts.");
    return value.map((part: unknown) => {
      requireValue(object(part), "Invalid content part.");
      if (part.type === "text") {
        keys(part, ["type", "text"]);
        requireValue(typeof part.text === "string", "Invalid text part.");
        return { type: "text", text: part.text };
      }
      requireValue(part.type === "image_url" && object(part.image_url), "Unsupported content part.");
      keys(part, ["type", "image_url"]);
      keys(part.image_url, ["url", "detail"]);
      requireValue(part.image_url.detail === undefined || part.image_url.detail === "auto", "Image detail is not supported.");
      const url = part.image_url.url;
      requireValue(typeof url === "string", "Invalid image URL.");
      const data = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(url);
      requireValue(data || /^https?:\/\//.test(url), "Unsupported image URL.");
      return { type: "image", source: data ? { type: "base64", media_type: data[1], data: data[2] } : { type: "url", url } };
    });
  }
  requireValue(Array.isArray(body.messages) && body.messages.length, "messages is required.");
  for (const message of body.messages) {
    requireValue(object(message), "Invalid message.");
    keys(message, ["role", "content", "tool_calls", "tool_call_id"]);
    if (message.role === "system" || message.role === "developer") {
      requireValue(messages.length === 0 && !message.tool_calls && !message.tool_call_id, "Only leading system instructions are supported.");
      const blocks = content(message.content);
      requireValue(blocks.every(b => b.type === "text"), "System content must be text.");
      system.push(...blocks);
      continue;
    }
    if (message.role === "tool") {
      requireValue(typeof message.tool_call_id === "string" && !message.tool_calls, "Invalid tool result.");
      messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: message.tool_call_id, content: content(message.content) }] });
      continue;
    }
    requireValue(["user", "assistant"].includes(message.role) && !message.tool_call_id, "Unsupported message role or tool_call_id.");
    const blocks = message.content === null && message.tool_calls ? [] : content(message.content);
    if (message.tool_calls !== undefined) {
      requireValue(message.role === "assistant" && Array.isArray(message.tool_calls), "Invalid tool_calls.");
      for (const call of message.tool_calls) {
        requireValue(object(call) && call.type === "function" && object(call.function), "Only function tools are supported.");
        keys(call, ["id", "type", "function"]);
        keys(call.function, ["name", "arguments"]);
        requireValue(typeof call.id === "string" && typeof call.function.name === "string" && typeof call.function.arguments === "string", "Invalid tool call.");
        let input: unknown;
        try { input = JSON.parse(call.function.arguments); } catch { throw new Error("Tool arguments must be valid JSON."); }
        requireValue(object(input), "Tool arguments must be a JSON object.");
        blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input });
      }
    }
    messages.push({ role: message.role, content: blocks });
  }
  const out: Obj = { model, messages, max_tokens: limit, stream: body.stream === true };
  if (system.length) out.system = system;
  for (const field of ["temperature", "top_p"]) if (body[field] !== undefined) out[field] = body[field];
  if (body.stop !== undefined) {
    requireValue(typeof body.stop === "string" || (Array.isArray(body.stop) && body.stop.every((s: unknown) => typeof s === "string")), "Invalid stop sequences.");
    out.stop_sequences = typeof body.stop === "string" ? [body.stop] : body.stop;
  }
  if (body.tools !== undefined) {
    requireValue(Array.isArray(body.tools), "Invalid tools.");
    out.tools = body.tools.map((tool: unknown) => {
      requireValue(object(tool) && tool.type === "function" && object(tool.function), "Only function tools are supported.");
      keys(tool, ["type", "function"]);
      keys(tool.function, ["name", "description", "parameters", "strict"]);
      requireValue(typeof tool.function.name === "string" && object(tool.function.parameters), "Invalid function tool.");
      return { name: tool.function.name, description: tool.function.description, input_schema: tool.function.parameters, ...(tool.function.strict !== undefined ? { strict: tool.function.strict } : {}) };
    });
  }
  if (body.tool_choice !== undefined) {
    const choice = body.tool_choice;
    if (typeof choice === "string") {
      requireValue(["auto", "none", "required"].includes(choice), "Invalid tool_choice.");
      out.tool_choice = { type: choice === "required" ? "any" : choice };
    } else {
      requireValue(object(choice) && choice.type === "function" && object(choice.function) && typeof choice.function.name === "string", "Invalid tool_choice.");
      keys(choice, ["type", "function"]); keys(choice.function, ["name"]);
      out.tool_choice = { type: "tool", name: choice.function.name };
    }
  }
  if (body.parallel_tool_calls !== undefined) {
    requireValue(typeof body.parallel_tool_calls === "boolean", "Invalid parallel_tool_calls.");
    out.tool_choice = { ...(out.tool_choice ?? { type: "auto" }), disable_parallel_tool_use: !body.parallel_tool_calls };
  }
  return out;
}

function finish(reason: unknown): string {
  if (reason === "max_tokens") return "length";
  if (reason === "tool_use") return "tool_calls";
  if (reason === "refusal") return "content_filter";
  requireValue(reason === "end_turn" || reason === "stop_sequence", `Unsupported upstream stop reason: ${reason}.`);
  return "stop";
}
function count(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
}
export function anthropicUsage(usage: Obj): { prompt_tokens: number; completion_tokens: number; total_tokens: number } {
  const prompt = (count(usage.input_tokens) ?? 0) + (count(usage.cache_read_input_tokens) ?? 0) + (count(usage.cache_creation_input_tokens) ?? 0);
  const completion = count(usage.output_tokens) ?? 0;
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion };
}
export function anthropicToChat(message: Obj, model: string): Obj {
  requireValue(message.type === "message" && Array.isArray(message.content) && object(message.usage), "Invalid upstream message.");
  let text = "";
  const calls: Obj[] = [];
  for (const block of message.content) {
    if (block.type === "text") { requireValue(!block.citations?.length, "Citations cannot be represented in Chat completions."); text += block.text; }
    else if (block.type === "tool_use") calls.push({ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input) } });
    else requireValue(block.type === "thinking" || block.type === "redacted_thinking", `Unsupported upstream content: ${block.type}.`);
  }
  return { id: message.id, object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message: { role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: finish(message.stop_reason) }], usage: anthropicUsage(message.usage) };
}

interface Context {
  response: Response; cleanup: () => void; upstream: RoutedUpstream; model: ModelEntry;
  auth: Authed; startedAt: number; promptTokens: number; chat: boolean; includeUsage?: boolean;
}
export async function relayAnthropic(ctx: Context, stream: boolean): Promise<Response> {
  const headers = new Headers(cors());
  const requestId = ctx.response.headers.get("request-id") ?? ctx.response.headers.get("x-request-id");
  if (requestId) headers.set("x-request-id", requestId);
  let usage: Obj = {};
  let chars = 0;
  let started = false;
  let finalOutputUsage = false;
  let failed = false;
  let settled = false;
  async function settle(status: number) {
    if (settled) return;
    settled = true;
    ctx.cleanup();
    const tokens = anthropicUsage(usage);
    const prompt = started ? (count(usage.input_tokens) !== undefined ? tokens.prompt_tokens : ctx.promptTokens) : 0;
    // message_start output_tokens is only a baseline, not a final count on disconnect.
    const completion = started ? (finalOutputUsage ? (count(usage.output_tokens) ?? Math.ceil(chars / 4)) : Math.max(count(usage.output_tokens) ?? 0, Math.ceil(chars / 4))) : 0;
    if (started && !failed) await markUpstreamSuccess(ctx.upstream.id);
    await recordUsage({ auth: ctx.auth, upstreamId: ctx.upstream.id, endpoint: ctx.chat ? "openai" : "anthropic", model: ctx.model.alias,
      promptTokens: prompt, completionTokens: completion, credits: started ? priceFor(ctx.model, prompt, completion) : 0,
      statusCode: status, latencyMs: Date.now() - ctx.startedAt });
  }
  function error(message: string, status: number) {
    return Response.json(ctx.chat ? { error: { type: "upstream_error", message } } : { type: "error", error: { type: "api_error", message } }, { status, headers });
  }
  if (!ctx.response.ok || !stream) {
    try {
      const payload = await ctx.response.json();
      if (!ctx.response.ok) {
        await settle(ctx.response.status);
        return error(payload?.error?.message ?? "Upstream provider returned an error.", ctx.response.status);
      }
      requireValue(object(payload) && payload.type === "message" && Array.isArray(payload.content) && object(payload.usage), "Invalid upstream message.");
      // Validate conversion before committing a successful response.
      const result = ctx.chat ? anthropicToChat(payload, ctx.model.alias) : { ...payload, model: ctx.model.alias };
      started = true; finalOutputUsage = true; usage = payload.usage; chars = JSON.stringify(payload.content).length;
      await settle(200);
      return Response.json(result, { headers });
    } catch {
      await settle(502);
      return error("Upstream returned an unreadable or unsupported body.", 502);
    } finally { ctx.cleanup(); }
  }
  if (!ctx.response.body) { await settle(502); return error("Upstream returned no stream.", 502); }
  headers.set("content-type", "text/event-stream; charset=utf-8");
  headers.set("cache-control", "no-cache");
  headers.set("X-Accel-Buffering", "no");
  const reader = ctx.response.body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let stopped = false;
  let id = "";
  const toolIndices = new Map<number, number>();
  const toolArguments = new Set<number>();
  const created = Math.floor(Date.now() / 1000);
  function chunk(delta: Obj, reason: string | null = null): Obj {
    return { id, object: "chat.completion.chunk", created, model: ctx.model.alias, choices: [{ index: 0, delta, finish_reason: reason }] };
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let emitted = false;
      const emit = (value: Obj) => { emitted = true; controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`)); };
      function event(frame: string) {
        const data = frame.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trimStart()).join("\n");
        if (!data) return;
        const e = JSON.parse(data);
        requireValue(object(e), "Invalid upstream event.");
        if (e.type === "message_start") { started = true; usage = { ...e.message.usage }; id = e.message.id; e.message.model = ctx.model.alias; }
        if (e.type === "message_delta") {
          usage = { ...usage, ...e.usage };
          if (count(e.usage?.output_tokens) !== undefined) finalOutputUsage = true;
        }
        if (e.type === "content_block_delta") chars += (e.delta.text ?? e.delta.partial_json ?? e.delta.thinking ?? "").length;
        if (e.type === "message_stop") stopped = true;
        if (e.type === "error") failed = true;
        if (!ctx.chat) { emitted = true; controller.enqueue(encoder.encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)); return; }
        if (e.type === "error") { emit({ error: e.error }); return; }
        if (e.type === "message_start") emit(chunk({ role: "assistant", content: "" }));
        if (e.type === "content_block_start") {
          const b = e.content_block;
          if (b.type === "tool_use") {
            const index = toolIndices.size; toolIndices.set(e.index, index);
            emit(chunk({ tool_calls: [{ index, id: b.id, type: "function", function: { name: b.name, arguments: Object.keys(b.input ?? {}).length ? JSON.stringify(b.input) : "" } }] }));
          } else if (b.type === "text") { if (b.text) emit(chunk({ content: b.text })); }
          else requireValue(b.type === "thinking" || b.type === "redacted_thinking", `Unsupported content: ${b.type}.`);
        }
        if (e.type === "content_block_delta") {
          if (e.delta.type === "text_delta") emit(chunk({ content: e.delta.text }));
          else if (e.delta.type === "input_json_delta") {
            requireValue(toolIndices.has(e.index), "Unknown tool block.");
            emit(chunk({ tool_calls: [{ index: toolIndices.get(e.index), function: { arguments: e.delta.partial_json } }] }));
          } else requireValue(["thinking_delta", "signature_delta"].includes(e.delta.type), `Unsupported delta: ${e.delta.type}.`);
        }
        if (e.type === "message_delta" && e.delta.stop_reason) emit(chunk({}, finish(e.delta.stop_reason)));
        if (e.type === "message_stop" && !failed) {
          if (ctx.includeUsage) emit({ ...chunk({}), choices: [], usage: anthropicUsage(usage) });
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        }
      }
      try {
        while (!emitted) {
        const { done, value } = await reader.read();
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, "\n");
        let end: number;
        while ((end = buffer.indexOf("\n\n")) !== -1) { event(buffer.slice(0, end)); buffer = buffer.slice(end + 2); }
        if (done) {
          if (buffer.trim()) event(buffer);
          requireValue(stopped || failed, "Upstream stream ended before message_stop.");
          await settle(failed ? 502 : 200); controller.close();
          return;
        }
        }
      } catch (err) {
        failed = true;
        await reader.cancel(err).catch(() => undefined);
        await settle(502).catch(() => undefined);
        emit(ctx.chat ? { error: { type: "upstream_error", message: "Upstream stream failed." } } : { type: "error", error: { type: "api_error", message: "Upstream stream failed." } });
        controller.close();
      }
    },
    async cancel(reason) { await reader.cancel(reason).catch(() => undefined); await settle(499).catch(() => undefined); },
  });
  return new Response(body, { headers });
}
