import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
const logs = [];
let selected = [];
const calls = [];
const gateway = {
  authenticate: async () => ({ ok: true, auth: { key: { rpm_limit: 100 }, db: {} } }),
  enforceRpm: async () => true,
  pickUpstream: async () => selected.shift() ?? null,
  bumpUpstream: async () => {}, markUpstreamFailure: async () => {}, markUpstreamSuccess: async () => {},
  recordUsage: async v => logs.push(v), shouldFailover: s => s === 429 || s >= 500,
  upstreamUrl: () => "http://mock/v1/messages",
  upstreamHeaders: (_, protocol) => ({ "x-api-key": "fake", ...(protocol === "anthropic" ? { "anthropic-version": "2023-06-01" } : {}) }),
};
const models = { resolveModel: async () => ({ alias: "alias", upstream_model: "claude-opus-5-5" }), priceFor: (_, p, c) => p + c };
const http = { cors: () => ({}), jsonError: (type, message, status) => Response.json({ error: { type, message } }, { status }), anthropicError: (type, message, status) => Response.json({ type: "error", error: { type, message } }, { status }) };
const imports = { "@/lib/gateway": gateway, "@/lib/models": models, "@/lib/http": http, "@/lib/tokens": { estimateTokens: () => 5, estimateMessageTokens: () => 7 }, "next/server": { NextResponse: { json: Response.json } }, "node:crypto": { randomUUID: () => "test" } };
let upstreamResponse;
function load(path) {
  const filename = new URL(path, import.meta.url);
  const source = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = { exports: {}, require: id => { assert.ok(id in imports, id); return imports[id]; }, Response, Request, Headers, AbortController, ReadableStream, TextEncoder, TextDecoder, setTimeout, clearTimeout,
    fetch: async (url, init) => { calls.push({ url, ...init, payload: JSON.parse(init.body) }); return typeof upstreamResponse === "function" ? upstreamResponse(init) : upstreamResponse; } };
  vm.runInNewContext(source, context, { filename: filename.pathname });
  return context.exports;
}
const helper = load("../src/lib/anthropic-upstream.ts");
imports["@/lib/anthropic-upstream"] = helper;
const routes = [load("../src/app/api/v1/messages/route.ts"), load("../src/app/api/v1/chat/completions/route.ts")];
const target = { id: "native", provider: { chat_path: "/v1/messages" } };
assert.equal(helper.nativeAnthropic(target), true);
assert.equal(helper.nativeAnthropic({ provider: { chat_path: "/messages" } }), true);
assert.equal(helper.nativeAnthropic({ provider: { chat_path: "/chat/completions" } }), false);
const input = { model: "alias", max_tokens: 100, messages: [{ role: "user", content: "hi" }] };
const usage = { input_tokens: 10, cache_read_input_tokens: 20, cache_creation_input_tokens: 30, output_tokens: 8 };
const message = { id: "msg_test", type: "message", role: "assistant", model: "upstream", content: [{ type: "text", text: "hello" }, { type: "tool_use", id: "tool_1", name: "lookup", input: { q: "a" } }], stop_reason: "tool_use", usage };
const events = [
  { type: "message_start", message: { ...message, content: [], usage: { ...usage, output_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "héllo" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tool_1", name: "lookup", input: {} } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"q":"a"}' } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 8 } },
  { type: "message_stop" },
];
function sse(list = events) {
  const bytes = new TextEncoder().encode(list.map(e => `event: ${e.type}\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join(""));
  let i = 0;
  return new Response(new ReadableStream({ pull(c) { if (i === bytes.length) c.close(); else c.enqueue(bytes.slice(i, ++i)); } }));
}
for (const [i, route] of routes.entries()) {
  for (const stream of [false, true]) {
    selected = [target]; logs.length = 0; calls.length = 0;
    upstreamResponse = stream ? sse() : Response.json(message);
    const body = { ...input, stream, ...(i && stream ? { stream_options: { include_usage: true } } : {}), ...(!i ? { thinking: { type: "adaptive" }, system: "keep" } : {}) };
    const response = await route.POST(new Request("http://local", { method: "POST", body: JSON.stringify(body) }));
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.equal(calls[0].payload.model, "claude-opus-5-5");
    assert.equal(calls[0].headers["anthropic-version"], "2023-06-01");
    assert.equal(calls[0].payload.stream_options, undefined);
    if (!i) assert.equal(calls[0].payload.thinking.type, "adaptive");
    if (stream) {
      assert.ok(text.includes(i ? '"tool_calls"' : '"input_json_delta"'));
      assert.ok(text.includes(i ? '"prompt_tokens":60' : '"message_stop"'));
      assert.equal(text.includes("[DONE]"), !!i);
    } else {
      const result = JSON.parse(text);
      assert.equal(result.model, "alias");
      if (i) { assert.equal(result.usage.prompt_tokens, 60); assert.equal(result.choices[0].message.tool_calls[0].function.arguments, '{"q":"a"}'); }
      else assert.equal(result.content[1].input.q, "a");
    }
    assert.equal(logs.length, 1); assert.equal(logs[0].promptTokens, 60); assert.equal(logs[0].completionTokens, 8); assert.equal(logs[0].credits, 68);
  }
  selected = [target, target]; calls.length = 0;
  upstreamResponse = () => calls.length === 1 ? Response.json({ error: { message: "retry" } }, { status: 429 }) : Response.json(message);
  assert.equal((await route.POST(new Request("http://local", { method: "POST", body: JSON.stringify(input) }))).status, 200);
  assert.equal(calls.length, 2);
}
for (const extra of [{ response_format: { type: "json_object" } }, { n: 2 }, { logprobs: true }, { messages: [{ role: "user", content: [{ type: "input_audio" }] }] }, { messages: [{ role: "assistant", content: null, tool_calls: [{ type: "function", id: "t", function: { name: "f", arguments: "invalid" } }] }] }]) {
  assert.throws(() => helper.chatToAnthropic({ ...input, ...extra }, "m"));
}
const converted = helper.chatToAnthropic({ ...input, messages: [{ role: "system", content: "rules" }, { role: "assistant", content: null, tool_calls: [{ type: "function", id: "t", function: { name: "f", arguments: "{}" } }] }, { role: "tool", tool_call_id: "t", content: "done" }] }, "m");
assert.equal(converted.system[0].text, "rules"); assert.equal(converted.messages[1].content[0].type, "tool_result");
// Error and truncated streams must not advertise successful completion.
for (const list of [events.slice(0, 3), [...events.slice(0, 3), { type: "error", error: { type: "overloaded_error", message: "busy" } }]]) {
  logs.length = 0;
  const response = await helper.relayAnthropic({ response: sse(list), cleanup() {}, upstream: target, model: { alias: "alias" }, auth: {}, startedAt: Date.now(), promptTokens: 7, chat: true }, true);
  const text = await response.text(); assert.ok(text.includes('"error"')); assert.ok(!text.includes("[DONE]")); assert.equal(logs.length, 1); assert.equal(logs[0].statusCode, 502); assert.equal(logs[0].completionTokens, 2);
}
let cancelled = false;
logs.length = 0;
const pending = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(events[0])}\n\n`)); }, cancel() { cancelled = true; } }));
const response = await helper.relayAnthropic({ response: pending, cleanup() {}, upstream: target, model: { alias: "alias" }, auth: {}, startedAt: Date.now(), promptTokens: 7, chat: true }, true);
const reader = response.body.getReader(); await reader.read(); await reader.cancel();
assert.equal(cancelled, true); assert.equal(logs.length, 1); assert.equal(logs[0].statusCode, 499);
console.log("PASS native Anthropic routes: JSON/SSE, tools, cached usage/billing, failover, validation, stream errors and cancellation");
