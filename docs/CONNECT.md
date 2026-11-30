# Client configuration

This guide connects a client to a Token Harbor deployment. Every snippet uses
two placeholders:

- `https://your-gateway.example.com` — the deployment origin, no trailing slash
- `sk-hub-REPLACE_ME` — one of your keys

Replace both before running anything.

The deployment speaks two wire protocols over the same host:

| Surface   | Endpoints                                                  | Auth header                    |
| --------- | ---------------------------------------------------------- | ------------------------------ |
| OpenAI    | `GET /v1/models`, `POST /v1/chat/completions`               | `Authorization: Bearer sk-hub-…` |
| Anthropic | `POST /v1/messages`                                        | `x-api-key: sk-hub-…`         |

Both accept either header; the split above is only to match what the official
SDKs send. CORS is open, so browser clients work without a proxy.

Upstreams are always called as OpenAI `chat/completions`, even when you are on
the Anthropic surface. The gateway translates in both directions.

---

## 1. Before you start

1. Sign in and open `/dashboard/keys`.
2. **Create key**. Give it a name and, optionally, an RPM limit (default 30, max
   600) and a credit quota. The full secret appears once, in the form
   `sk-hub-` followed by 40 characters. Copy it now; the dashboard only keeps a
   masked tail.
3. Open `/shop` and buy a pack if the balance is zero. Every request is billed
   from the prepaid balance, and an empty balance is refused with `402` before
   any upstream call.
4. Take the origin from `/dashboard/quickstart`. The card's gateway-endpoint
   line shows it with `/v1` appended; its Claude Code snippet shows the bare
   origin, which is what Anthropic clients need. The value is the deployment's
   `NEXT_PUBLIC_SITE_URL`; it is not derived from the request host.

### Live deployment

The running instance for this repo is `https://vxezrouter.vercel.app`. Its
current catalog is:

| `id`                  | notes                                    |
| --------------------- | ---------------------------------------- |
| `fast`                | cheapest pool, smallest context          |
| `deepseek-v4.1-flash` | DeepSeek v4.1 Flash 1017, uncensored     |
| `deepseek-v4.1-flash-2011` | same family, 2011 build              |

Catalog entries can be retired without notice; `GET /v1/models` is the source
of truth at any moment.

Each alias can route to a custom provider's key pool or one pinned upstream
key. The operator manages this at `/admin/providers` and `/admin/models`.
Clients send only the public alias and their gateway key; provider credentials
stay on the server. Pool retries stay within that provider. A pinned alias
returns an upstream error if its key is unavailable rather than using another
credential.

Shop purchases spend VND wallet funds and add API usage credits. Redeem a
wallet code at `/dashboard/wallet`, then buy a pack at `/shop`; a credits code
adds API balance directly. Bitcoin funding is not configured yet.

Check reachability first. `GET /v1/models` needs no key:

```bash
curl -s https://your-gateway.example.com/v1/models
```

Expect `{"object":"list","data":[…]}`. A 404 here means the host is wrong; an
empty `data` array means the deployment has no active aliases. Fix either
before configuring a client. `/v1/models` is unauthenticated, so it does not
check the key — the completion call below does.

Then confirm the key against the catalog and one completion:

```bash
curl -s https://your-gateway.example.com/v1/models \
  -H "Authorization: Bearer sk-hub-REPLACE_ME"

curl -s https://your-gateway.example.com/v1/chat/completions \
  -H "Authorization: Bearer sk-hub-REPLACE_ME" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "MODEL_FROM_THE_LIST",
    "messages": [{ "role": "user", "content": "Say hello in one sentence." }]
  }'
```

`model` is whatever `id` the catalog returned. Aliases are configured per
deployment, so none of the model names below are guaranteed to exist on yours.
Read the list, pick from it.

The model lookup is case-insensitive and also matches the entry's internal id
and its upstream model name, but send the `id` from `/v1/models` and you will
never hit an ambiguity.

---

## 2. Claude Code

Claude Code talks the Anthropic protocol and appends `/v1/messages` to
`ANTHROPIC_BASE_URL`, so the base URL is the origin **without** `/v1`.

bash / zsh, current shell:

```bash
export ANTHROPIC_BASE_URL=https://your-gateway.example.com
export ANTHROPIC_AUTH_TOKEN=sk-hub-REPLACE_ME
export ANTHROPIC_MODEL=MODEL_FROM_THE_LIST
export ANTHROPIC_DEFAULT_HAIKU_MODEL=MODEL_FROM_THE_LIST_FOR_BACKGROUND
claude
```

PowerShell, current session:

```powershell
$env:ANTHROPIC_BASE_URL = "https://your-gateway.example.com"
$env:ANTHROPIC_AUTH_TOKEN = "sk-hub-REPLACE_ME"
$env:ANTHROPIC_MODEL = "MODEL_FROM_THE_LIST"
$env:ANTHROPIC_DEFAULT_HAIKU_MODEL = "MODEL_FROM_THE_LIST_FOR_BACKGROUND"
claude
```

Persistent variant, `~/.claude/settings.json`:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "https://your-gateway.example.com",
    "ANTHROPIC_AUTH_TOKEN": "sk-hub-REPLACE_ME",
    "ANTHROPIC_MODEL": "MODEL_FROM_THE_LIST",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "MODEL_FROM_THE_LIST_FOR_BACKGROUND"
  }
}
```

A variable set in `settings.json` wins over the same key exported in a shell;
the shell copy only covers sessions that do not load that settings file.

Notes that matter:

- **No trailing `/v1`.** `ANTHROPIC_BASE_URL=https://host/v1` makes the client
  request `/v1/v1/messages`, which 404s and surfaces as "no models".
- **`ANTHROPIC_MODEL` must be an alias from `/v1/models`.** There is no default
  that maps to your deployment.
- Claude Code also launches small background calls against the haiku slot. If
  `ANTHROPIC_DEFAULT_HAIKU_MODEL` (older builds read `ANTHROPIC_SMALL_FAST_MODEL`)
  points at a missing alias, those requests 404 while the main loop still works.
  Set it to a cheap alias from your catalog, or to the same alias as
  `ANTHROPIC_MODEL`.
- `ANTHROPIC_AUTH_TOKEN` is sent as `Authorization: Bearer`. If `ANTHROPIC_API_KEY`
  is already exported it is sent as `x-api-key` instead; both are accepted, so
  either works, but do not keep a stale one pointing at api.anthropic.com.
- Tool use, images and streaming are supported. `max_tokens` is mandatory on the
  Anthropic surface and Claude Code sends it.
- `anthropic-beta` headers are forwarded by Claude Code but ignored by the
  gateway (see section 8).

---

## 3. OpenAI SDK

### Python

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://your-gateway.example.com/v1",
    api_key="sk-hub-REPLACE_ME",
)

response = client.chat.completions.create(
    model="MODEL_FROM_THE_LIST",
    messages=[{"role": "user", "content": "Say hello in one sentence."}],
)

print(response.choices[0].message.content)
```

Streaming:

```python
stream = client.chat.completions.create(
    model="MODEL_FROM_THE_LIST",
    messages=[{"role": "user", "content": "Count to twenty."}],
    stream=True,
)
for chunk in stream:
    delta = chunk.choices[0].delta.content
    if delta:
        print(delta, end="", flush=True)
```

### TypeScript

```ts
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://your-gateway.example.com/v1",
  apiKey: "sk-hub-REPLACE_ME",
});

const response = await client.chat.completions.create({
  model: "MODEL_FROM_THE_LIST",
  messages: [{ role: "user", content: "Say hello in one sentence." }],
});

console.log(response.choices[0]?.message?.content);
```

The SDK appends `/chat/completions` to `baseURL`, so `baseURL` ends in `/v1`.
Points to watch:

- Tool calls are forwarded to the upstream unchanged.
- On streamed calls the gateway forces `stream_options.include_usage = true`
  even if you do not set it, so the final chunks carry a `usage` object.
- The SDK's automatic retries are safe: a retried request is billed only if it
  reaches a healthy upstream.

---

## 4. Anthropic SDK

### Python

```python
from anthropic import Anthropic

client = Anthropic(
    base_url="https://your-gateway.example.com",
    api_key="sk-hub-REPLACE_ME",
)

message = client.messages.create(
    model="MODEL_FROM_THE_LIST",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Say hello in one sentence."}],
)

print(message.content[0].text)
```

Streaming:

```python
with client.messages.stream(
    model="MODEL_FROM_THE_LIST",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Count to twenty."}],
) as stream:
    for text in stream.text_stream:
        print(text, end="", flush=True)
```

### TypeScript

```ts
import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic({
  baseURL: "https://your-gateway.example.com",
  apiKey: "sk-hub-REPLACE_ME",
});

const message = await client.messages.create({
  model: "MODEL_FROM_THE_LIST",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Say hello in one sentence." }],
});

console.log(message.content[0]);
```

The SDK appends `/v1/messages` to `baseURL`, so this one is the origin with no
`/v1`. Supported body fields: `model`, `messages`, `max_tokens`, `system`,
`tools`, `tool_choice`, `temperature`, `top_p`, `stop_sequences`, `stream`.
Anything else you send (`metadata`, `thinking`, `anthropic-beta`-gated features)
is dropped when the body is rebuilt for the upstream.

Tool use round-trips: `tool_use` blocks come back with `stop_reason: "tool_use"`,
and `tool_result` blocks (text or image content) are translated on the way in.
Images, base64 and URL sources both work.

---

## 5. curl

### OpenAI shape

```bash
curl -s https://your-gateway.example.com/v1/chat/completions \
  -H "Authorization: Bearer sk-hub-REPLACE_ME" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "MODEL_FROM_THE_LIST",
    "messages": [{ "role": "user", "content": "Say hello in one sentence." }]
  }'
```

Streaming, `-N` disables curl buffering:

```bash
curl -N https://your-gateway.example.com/v1/chat/completions \
  -H "Authorization: Bearer sk-hub-REPLACE_ME" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "MODEL_FROM_THE_LIST",
    "stream": true,
    "messages": [{ "role": "user", "content": "Count to twenty." }]
  }'
```

### Anthropic shape

```bash
curl -s https://your-gateway.example.com/v1/messages \
  -H "x-api-key: sk-hub-REPLACE_ME" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "MODEL_FROM_THE_LIST",
    "max_tokens": 512,
    "messages": [{ "role": "user", "content": "Say hello in one sentence." }]
  }'
```

`anthropic-version` is not validated; keeping it set matches the SDKs.

Streaming on the Anthropic shape is the same with `-N` and `"stream": true`.
The response is a sequence of named events (`message_start`, `content_block_delta`,
`message_stop` and so on), not raw JSON.

---

## 6. Editors and desktop clients

Each of these stores the key locally. Use a dedicated key per client so you can
revoke one without touching the others.

### Cursor

- Provider: **OpenAI** with the base-URL override ("Override OpenAI Base URL").
- Base URL: `https://your-gateway.example.com/v1`
- Gotcha: Cursor validates the URL against `/models` when it saves and hides
  models that are not in its built-in list. Add the alias manually with the
  "Add model" action. The Anthropic provider has no base-URL field in most
  builds, so route Claude-class aliases through the OpenAI override instead.

### Cline

- Provider: **OpenAI Compatible**.
- Base URL: `https://your-gateway.example.com/v1`
- Model ID: an alias, typed in full.
- Gotcha: set the context window in Cline's model configuration to the value in
  `/v1/models`; the default is small and silently truncates history.

### Continue

`~/.continue/config.yaml`:

```yaml
models:
  - name: Token Harbor
    provider: openai
    model: MODEL_FROM_THE_LIST
    apiBase: https://your-gateway.example.com/v1
    apiKey: sk-hub-REPLACE_ME
    contextLength: 128000
```

- Gotcha: the field is `apiBase`, not `baseURL`. Autocomplete/edit uses a
  separate `tabAutocompleteModel` entry; duplicate the block there if you use it.

### Roo Code

- Provider: **OpenAI Compatible**.
- Base URL: `https://your-gateway.example.com/v1`
- Model ID: an alias, typed in full.
- Gotcha: Roo appends `/chat/completions` to whatever base URL you enter, so the
  `/v1` must be in the field. Enable streaming in the provider settings or
  output arrives only after completion.

### LibreChat

`librechat.yaml`:

```yaml
endpoints:
  custom:
    - name: "Token Harbor"
      apiKey: "${TOKEN_HARBOR_KEY}"
      baseURL: "https://your-gateway.example.com/v1"
      models:
        default: ["MODEL_FROM_THE_LIST"]
        fetch: true
      titleConvo: true
```

- Gotcha: `models.default` must list every alias you want in the picker; an
  empty list gives an empty picker even with `fetch: true`. LibreChat sends the
  key as `Authorization: Bearer` for custom endpoints.

### Open WebUI

- Admin Settings → Connections → OpenAI: URL `https://your-gateway.example.com/v1`,
  key `sk-hub-REPLACE_ME`.
- Gotcha: the `/v1` belongs in the URL; the bare origin 404s. If Open WebUI runs
  in Docker against a local deployment, use `host.docker.internal:<port>`.
  Turn off Direct Connections if users should not supply their own keys.

---

## 7. Frameworks

### LangChain (Python)

```python
from langchain_openai import ChatOpenAI

llm = ChatOpenAI(
    base_url="https://your-gateway.example.com/v1",
    api_key="sk-hub-REPLACE_ME",
    model="MODEL_FROM_THE_LIST",
)

for chunk in llm.stream("Count to twenty."):
    print(chunk.content, end="", flush=True)
```

Anthropic-flavoured client (base URL is the origin):

```python
from langchain_anthropic import ChatAnthropic

llm = ChatAnthropic(
    base_url="https://your-gateway.example.com",
    api_key="sk-hub-REPLACE_ME",
    model="MODEL_FROM_THE_LIST",
    max_tokens=1024,
)
```

### LlamaIndex

```python
from llama_index.llms.openai_like import OpenAILike

llm = OpenAILike(
    api_base="https://your-gateway.example.com/v1",
    api_key="sk-hub-REPLACE_ME",
    model="MODEL_FROM_THE_LIST",
    is_chat_model=True,
    context_window=128000,
)
```

`is_chat_model=True` is required; without it LlamaIndex uses the completions
shape.

### LiteLLM proxy

`config.yaml`:

```yaml
model_list:
  - model_name: MODEL_FROM_THE_LIST
    litellm_params:
      model: openai/MODEL_FROM_THE_LIST
      api_base: https://your-gateway.example.com/v1
      api_key: os.environ/TOKEN_HARBOR_KEY
```

```bash
export TOKEN_HARBOR_KEY=sk-hub-REPLACE_ME
litellm --config config.yaml
```

For the Anthropic path use `model: anthropic/MODEL_FROM_THE_LIST` and set
`api_base` to the origin; LiteLLM appends `/v1/messages` itself.

---

## 8. Framework notes

### Vercel AI SDK

```ts
import { createOpenAI } from "@ai-sdk/openai";
import { generateText, streamText } from "ai";

const hub = createOpenAI({
  baseURL: "https://your-gateway.example.com/v1",
  apiKey: "sk-hub-REPLACE_ME",
});

const { text } = await generateText({
  model: hub("MODEL_FROM_THE_LIST"),
  prompt: "Say hello in one sentence.",
});

const { textStream } = streamText({
  model: hub("MODEL_FROM_THE_LIST"),
  prompt: "Count to twenty.",
});
```

Anthropic provider: `createAnthropic({ baseURL: "https://your-gateway.example.com", apiKey })`.

### Plain fetch

`EventSource` cannot POST, so read the body yourself:

```ts
const res = await fetch("https://your-gateway.example.com/v1/chat/completions", {
  method: "POST",
  headers: {
    Authorization: "Bearer sk-hub-REPLACE_ME",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    model: "MODEL_FROM_THE_LIST",
    stream: true,
    messages: [{ role: "user", content: "Count to twenty." }],
  }),
});

if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);

const reader = res.body!.getReader();
const decoder = new TextDecoder();
let buffer = "";

for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });

  let split: number;
  while ((split = buffer.indexOf("\n\n")) !== -1) {
    const frame = buffer.slice(0, split);
    buffer = buffer.slice(split + 2);
    const line = frame.split("\n").find((l) => l.startsWith("data: "));
    if (!line) continue;
    const data = line.slice(6);
    if (data === "[DONE]") continue;
    const chunk = JSON.parse(data);
    const delta = chunk.choices?.[0]?.delta?.content;
    if (delta) process.stdout.write(delta);
  }
}
```

The gateway relays upstream SSE bytes unchanged, so a client must tolerate
comments, blank lines and chunk boundaries that split a frame. It does not
invent a `[DONE]` the upstream did not send.

### Anthropic-beyond-the-translation

The Anthropic route rebuilds the body. These fields survive: `model`, `messages`,
`max_tokens`, `system`, `tools`, `tool_choice`, `temperature`, `top_p`,
`stop_sequences`, `stream`. `tool_choice.disable_parallel_tool_use` becomes
`parallel_tool_calls: false`. Anything else is dropped. Beta headers are not
gated — they are accepted and ignored.

---

## 9. Streaming and errors

### Framing

Both streamed routes answer with:

```
content-type: text/event-stream; charset=utf-8
cache-control: no-cache
connection: keep-alive
X-Accel-Buffering: no
Access-Control-Allow-Origin: *
```

OpenAI frames are `data: {json}` separated by blank lines, ending with
`data: [DONE]` when the upstream sends it. The gateway also injects
`stream_options.include_usage` so a final usage frame is available for billing.

Anthropic frames are named events:

```
event: message_start
data: {"type":"message_start","message":{…}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}

event: message_stop
data: {"type":"message_stop"}
```

Text arrives as `text_delta`, tool arguments as `input_json_delta` (`partial_json`
fragments that concatenate into one JSON object). There are no `ping` events;
do not rely on a heartbeat to keep a connection open. `message_delta` always
carries the final `stop_reason` and `output_tokens`, and `message_stop` is always
sent on a clean end or an upstream error.

**The Anthropic stream is not exclusively Anthropic frames.** The gateway
translates chunk by chunk while also forwarding the upstream bytes verbatim, so
the same stream carries the original OpenAI `data: {…}` lines and `data: [DONE]`
between the named events. Parse by the `event:` field and skip bare `data:`
frames, as the official SDK does. Do not assume every `data:` line fits the
Anthropic schema.

### Headers the gateway actually sets

- `Retry-After: 60` on `429`.
- `x-request-id` on non-streamed replies, copied from the upstream response
  only when the upstream supplied one. It is not generated here and is absent
  on streams.
- `x-upstream-attempts` on the final `upstream_error` after every key failed.
- `Cache-Control: public, s-maxage=60, stale-while-revalidate=120` on `/v1/models`.
- Full CORS allow-list on every route, with `OPTIONS` answering `204`.

### Error bodies

OpenAI surface:

```json
{ "error": { "message": "…", "type": "invalid_api_key", "code": "invalid_api_key" } }
```

Anthropic surface:

```json
{ "type": "error", "error": { "type": "authentication_error", "message": "…" } }
```

The Anthropic surface types `402` as `invalid_request_error`; the OpenAI surface
uses `insufficient_credits` and `key_quota_exceeded`. Branch on the status code,
not the type string.

| Status | Meaning | Retry? |
| ------ | ------- | ------ |
| 400 | Malformed JSON, missing `model`/`messages`, missing `max_tokens` on Anthropic | No |
| 401 | Missing, malformed (`sk-hub-` prefix required) or unknown key | No — fix the key |
| 402 | Balance is zero, or this key hit its `quota_limit` | No — top up or raise the quota |
| 403 | Key disabled, or the account is banned | No |
| 404 | Alias absent or `active: false` | No — re-read `/v1/models` |
| 429 | Key exceeded its RPM, counted over the trailing 60 s | Yes — wait `Retry-After` |
| 502 | No healthy upstream key (`upstream_unavailable`) or every attempt failed (`upstream_error`) | Yes — with backoff |

Retry `408`, `429`, `502` and transport errors with exponential backoff and
jitter. Do not retry `4xx` other than `408` and `429`.

`408` is a partial exception: the Anthropic surface fails over to the next key
on an upstream `408`, the OpenAI surface relays it to you instead. Treat it as
retryable on both.

### Failover

An upstream reply of `401`, `402`, `403`, `408`, `429` or `5xx` retires that
key for the request and moves to the next, up to three attempts. If all three
fail, the last upstream status is returned as-is, except `5xx`, which is folded
to `502 upstream_error`, with `x-upstream-attempts` set to the number of keys
tried. A key that answers `401`/`403` is marked invalid, `402` exhausted, and
`429`/`5xx` cooling down for 60 seconds.

A key only fails over on the upstream's status. Once headers arrive, a stream
that breaks mid-body is finished, not retried — the client sees EOF.

### Billing

Charges are integer credits. 1,000,000 credits = $1.

```
charge = max(1, ceil((price_in_per_mtok × prompt_tokens
                    + price_out_per_mtok × completion_tokens) / 1_000_000))
```

The minimum is 1 credit per request. Pricing is per model and visible in
`/v1/models` under `pricing`. Usage comes from the upstream `usage` block; when
an upstream omits it, tokens are estimated at roughly one per four characters
(850 per base64 image). Failed upstream attempts are not charged — only the
attempt that produces a response is. A stream is billed when it settles, even
if you disconnect mid-way.

There is **no pre-flight estimate**. A call is admitted when the balance is
greater than zero, can overshoot the remaining balance, and leaves the balance
floored at zero. The next call after that gets `402`.

---

## 10. Troubleshooting

| Symptom | Cause | Fix |
| ------- | ----- | --- |
| `401 invalid_api_key` | Key typo, missing `sk-hub-` prefix, key deleted, or the header is not `Authorization: Bearer` / `x-api-key` | Create a fresh key, paste the full secret, check the header name |
| `401` only from Claude Code | `ANTHROPIC_AUTH_TOKEN` unset, so the client logs into claude.ai instead | Export it, or unset a stale `ANTHROPIC_API_KEY` pointing at Anthropic |
| `402 insufficient_credits` | Balance is zero | Top up at `/shop` |
| `402 key_quota_exceeded` | `credits_used` reached `quota_limit` on this key | Raise the quota or create another key |
| `404 model_not_found` | Alias not in this deployment, or set to `active: false` | `GET /v1/models` and use an `id` from it |
| `404` on every call from a client | Base URL wrong: `/v1` included for an Anthropic client, or `/v1` missing for an OpenAI client | Anthropic clients take the bare origin; OpenAI clients take the origin plus `/v1` |
| `404` from a browser or another host | Requesting `https://host/v1/v1/...` | Remove the duplicate segment |
| `429 rate_limit_exceeded` | Key RPM reached; default is 30 per minute | Wait `Retry-After`, lower concurrency, raise `rpm_limit` (max 600) or add a key |
| `400 invalid_request_error` | Body is not JSON, `messages` empty or absent, `model` missing, `max_tokens` missing on Anthropic | Send the shapes in sections 3–5 |
| Claude Code shows no models | Base URL has `/v1`, `ANTHROPIC_MODEL` is not an alias, or the catalog is empty | Use the bare origin, set `ANTHROPIC_MODEL` from `/v1/models`, confirm the catalog is non-empty with curl |
| Stream stops at about 300 s | Vercel caps the route at 300 s; attempt selection stops at 270 s and header wait is 60 s per attempt | Lower `max_tokens`, keep streaming on, split long jobs |
| Stream ends with no `message_stop` | Client cancelled or upstream broke the socket | Treat EOF without `message_stop` as truncated and re-request |
| Every call `502 upstream_unavailable` | The operator's key pool is empty or cooling down | Not a client problem — surface it and retry later |
| CORS preflight fails | Non-standard header sent | Stick to the allow-list: `Authorization`, `x-api-key`, `anthropic-version`, `anthropic-beta`, `content-type`, plus the `x-stainless-*` set |
| Cursor rejects the URL on save | It probes `/models` and the deployment returned 404 | Confirm `https://host/v1/models` answers first, then add the alias manually |

When escalating, include the status code, the response body, the time and
`x-request-id` if the reply carried one.
