import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowUpRight,
  Bot,
  Braces,
  FileCode2,
  KeyRound,
  Terminal,
  TriangleAlert,
} from "lucide-react";
import { requireUser } from "@/lib/auth";
import { env } from "@/lib/env";
import { publicModels } from "@/lib/models";
import { createSupabaseServer } from "@/lib/supabase/ssr";
import {
  Badge,
  Card,
  CardHeader,
  CopyButton,
} from "@/components/ui";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Quick start",
  description:
    "Copy a ready-made snippet and send your first request through the gateway.",
};

interface ProviderCard {
  id: string;
  title: string;
  language: string;
  hint: string;
  body: string;
  footnote: string;
}

const FALLBACK_MODEL = "gpt-4o-mini";

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function buildProviders(
  base: string,
  key: string,
  model: string,
): ProviderCard[] {
  return [
    {
      id: "curl",
      title: "cURL",
      language: "shell",
      hint: "Smoke-test the endpoint from any terminal.",
      body: `curl ${shellQuote(`${base}/v1/chat/completions`)} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": ${JSON.stringify(model)},
    "messages": [
      { "role": "user", "content": "Say hello in one sentence." }
    ]
  }'`,
      footnote:
        "Add \"stream\": true and pipe through the SSE parser of your choice to stream tokens.",
    },
    {
      id: "python",
      title: "Python · openai SDK",
      language: "python",
      hint: "Point the official OpenAI client at the gateway.",
      body: `from openai import OpenAI

client = OpenAI(
    base_url=${JSON.stringify(`${base}/v1`)},
    api_key=${JSON.stringify(key)},
)

response = client.chat.completions.create(
    model=${JSON.stringify(model)},
    messages=[{"role": "user", "content": "Say hello in one sentence."}],
)

print(response.choices[0].message.content)`,
      footnote:
        "Streaming: set stream=True and iterate over the returned chunks.",
    },
    {
      id: "node",
      title: "Node · openai SDK",
      language: "typescript",
      hint: "Same SDK, same override — baseURL and apiKey.",
      body: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: ${JSON.stringify(`${base}/v1`)},
  apiKey: ${JSON.stringify(key)},
});

const response = await client.chat.completions.create({
  model: ${JSON.stringify(model)},
  messages: [{ role: "user", content: "Say hello in one sentence." }],
});

console.log(response.choices[0].message.content);`,
      footnote:
        "Model aliases listed on the status page are accepted verbatim.",
    },
    {
      id: "claude-code",
      title: "Claude Code",
      language: "shell",
      hint: "Route the Anthropic-compatible endpoint through the gateway.",
      body: `export ANTHROPIC_BASE_URL=${JSON.stringify(base)}
export ANTHROPIC_API_KEY=${JSON.stringify(key)}

claude`,
      footnote:
        "Use ANTHROPIC_AUTH_TOKEN instead of ANTHROPIC_API_KEY if your client sends a bearer token.",
    },
  ];
}

export default async function QuickstartPage() {
  const { userId } = await requireUser();
  const supabase = await createSupabaseServer();

  const [keyResult, models] = await Promise.all([
    supabase
      .from("api_keys")
      .select("id, name, key_display")
      .eq("user_id", userId)
      .eq("is_active", true)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle<{ id: string; name: string; key_display: string }>(),
    publicModels(),
  ]);

  const activeKey = keyResult.data;
  const model = models[0]?.id ?? FALLBACK_MODEL;
  const display = activeKey?.key_display ?? "sk-hub-YOUR-API-KEY";
  const base = env.publicSiteUrl;
  const providers = buildProviders(base, display, model);

  return (
    <div className="space-y-5">
      <Card className="border-mint/20 bg-mint/[0.04]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-2.5">
            <KeyRound size={16} className="mt-0.5 shrink-0 text-mint" />
            <div>
              <p className="text-[13px] font-medium">Your gateway endpoint</p>
              <code className="mt-1 block break-all font-mono text-[12px] text-mint">
                {base}/v1
              </code>
              <p className="mt-1.5 text-[12px] text-muted">
                Requests authenticate with{" "}
                <code className="font-mono text-fg">Authorization: Bearer</code>{" "}
                or <code className="font-mono text-fg">x-api-key</code>.
              </p>
            </div>
          </div>
          <Link
            href="/dashboard/keys"
            className="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted hover:text-fg"
          >
            Manage keys
            <ArrowUpRight size={13} />
          </Link>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel/70 px-3 py-2">
          <span className="text-[11.5px] text-dim">Active key</span>
          {activeKey ? (
            <>
              <code className="font-mono text-[12px] text-fg">
                {activeKey.key_display}
              </code>
              <Badge tone="ok">{activeKey.name}</Badge>
            </>
          ) : (
            <Badge tone="warn">no active key</Badge>
          )}
        </div>
        <p className="mt-2 text-[11.5px] text-dim">
          Keys stay masked after creation — replace the masked tail with the
          full secret you saved when the key was issued.
        </p>
      </Card>

      {!activeKey && (
        <Card className="border-warn/30 bg-warn/[0.06]">
          <div className="flex items-start gap-2.5">
            <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warn" />
            <div>
              <p className="text-[13px] font-medium text-warn">
                No active API key
              </p>
              <p className="mt-0.5 text-[12px] text-muted">
                The snippets below use a placeholder. Create a key first, then
                swap the placeholder for the secret shown once at creation.
              </p>
            </div>
          </div>
        </Card>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        {providers.map((provider) => (
          <Card key={provider.id} className="flex flex-col">
            <CardHeader
              title={provider.title}
              hint={provider.hint}
              action={
                <CopyButton
                  value={provider.body}
                  label="Copy snippet"
                  size="sm"
                />
              }
            />
            <div className="mb-2 flex items-center gap-1.5 text-dim">
              {provider.id === "curl" || provider.id === "claude-code" ? (
                <Terminal size={13} />
              ) : provider.id === "python" ? (
                <FileCode2 size={13} />
              ) : (
                <Braces size={13} />
              )}
              <span className="font-mono text-[11px]">{provider.language}</span>
            </div>
            <pre className="flex-1 overflow-x-auto rounded-lg border border-line bg-ink p-3">
              <code className="font-mono text-[11.5px] leading-relaxed text-fg">
                {provider.body}
              </code>
            </pre>
            <p className="mt-2 text-[11.5px] text-dim">{provider.footnote}</p>
          </Card>
        ))}
      </div>

      <Card>
        <div className="flex items-start gap-2.5">
          <Bot size={16} className="mt-0.5 shrink-0 text-violet" />
          <div>
            <p className="text-[13px] font-medium">OpenAI and Anthropic compatible</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
              Point any SDK that accepts a custom base URL at{" "}
              <code className="font-mono text-fg">{base}/v1</code>. Existing
              OpenAI tooling uses <code className="font-mono text-fg">{base}/v1/chat/completions</code>;
              Anthropic clients use <code className="font-mono text-fg">{base}/v1/messages</code>.
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
