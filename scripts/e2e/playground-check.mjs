// Dependency-free regression checks against the actual playground request code.
// Run: node scripts/e2e/playground-check.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const root = new URL("../../", import.meta.url);
const source = await readFile(new URL("src/app/dashboard/playground/request.ts", root), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { fullApiKey, readCompletion } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
const secret = `sk-hub-${"a".repeat(40)}`; // Synthetic fixture; never log credentials.
for (const bad of ["", "sk-hub-abcd…1234", `sk-hub-${"a".repeat(40)}…`, "sk-hub-abcd...1234", secret.slice(0, -1), `${secret}\r\ninjected`, secret.replace("a", "é")]) {
  assert.throws(() => fullApiKey(bad), /full API key/);
}
assert.equal(fullApiKey(` ${secret}\n`), secret);
assert.doesNotThrow(() => new Headers({ authorization: `Bearer ${fullApiKey(secret)}` }));

const encoder = new TextEncoder();
const event = (value) => `data: ${JSON.stringify(value)}\r\n\r\n`;
function stream(parts) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(typeof part === "string" ? encoder.encode(part) : part);
      controller.close();
    },
  }), { headers: { "content-type": "text/event-stream" } });
}
const content = event({ choices: [{ delta: { content: "Hello 🌍" } }] });
const usage = event({ usage: { prompt_tokens: 2, completion_tokens: 3 } });
const bytes = encoder.encode(content + usage + "data: [DONE]");
const chunks = [];
await readCompletion(stream(Array.from(bytes, (byte) => new Uint8Array([byte]))), (chunk) => chunks.push(chunk));
assert.equal(chunks[0].choices[0].delta.content, "Hello 🌍");
assert.equal(chunks[1].usage.completion_tokens, 3);

for (const status of [401, 402, 429, 503]) {
  await assert.rejects(readCompletion(new Response(JSON.stringify({ error: { message: `gateway ${status}` } }), { status }), () => {}), new RegExp(`gateway ${status}`));
}
await assert.rejects(readCompletion(new Response("unavailable", { status: 502 }), () => {}), /502/);
await assert.rejects(readCompletion(new Response("{}", { headers: { "content-type": "application/json" } }), () => {}), /did not return a chat stream/);
let partial = "";
await assert.rejects(readCompletion(stream([content, event({ error: { message: "upstream failed" } })]), (chunk) => { partial += chunk.choices?.[0]?.delta?.content ?? ""; }), /upstream failed/);
assert.equal(partial, "Hello 🌍");
await assert.rejects(readCompletion(stream([content]), () => {}), /ended before completion/);
await assert.rejects(readCompletion(stream(["data: {broken}\n\n"]), () => {}), /invalid chat stream/);
await assert.rejects(readCompletion(new Response(new ReadableStream({ start(controller) { controller.error(new DOMException("Stopped", "AbortError")); } }), { headers: { "content-type": "text/event-stream" } }), () => {}), { name: "AbortError" });

// Guard the original UI bug as well as the parser: labels never initialize secrets.
const ui = await readFile(new URL("src/app/dashboard/playground/playground.tsx", root), "utf8");
assert.match(ui, /\[keyValue, setKeyValue\] = useState\(""\)/);
assert.match(ui, /secret = fullApiKey\(keyValue\)/);
assert.match(ui, /authorization: `Bearer \$\{secret\}`/);
assert.match(ui, /type="password"/);
assert.doesNotMatch(ui, /localStorage|useState\(keyDisplay\)/);
assert.match(ui, /setKeyValue\(fullApiKey\(stored\)\)/);
assert.match(ui, /role="alert"/);
assert.match(ui, /PlaygroundSession key=\{activeKey.id\}/);
console.log("PASS playground: masked/invalid keys blocked; full-key headers; fragmented UTF-8 SSE; usage; HTTP/in-stream/malformed/truncated errors; abort; UI secret handling.");
