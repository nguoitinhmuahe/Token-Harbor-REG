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
import { getI18n } from "@/lib/i18n/server";
import type { T } from "@/components/i18n-provider";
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

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t("shell.quickstart"), description: t("quick.compat.title") };
}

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
  t: T,
  base: string,
  key: string,
  model: string,
): ProviderCard[] {
  return [
    {
      id: "curl",
      title: "cURL",
      language: "shell",
      hint: t("quick.curl.hint"),
      body: `curl ${shellQuote(`${base}/v1/chat/completions`)} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": ${JSON.stringify(model)},
    "messages": [
      { "role": "user", "content": "Say hello in one sentence." }
    ]
  }'`,
      footnote: t("quick.curl.note"),
    },
    {
      id: "python",
      title: "Python · openai SDK",
      language: "python",
      hint: t("quick.python.hint"),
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
      footnote: t("quick.python.note"),
    },
    {
      id: "node",
      title: "Node · openai SDK",
      language: "typescript",
      hint: t("quick.node.hint"),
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
      footnote: t("quick.node.note"),
    },
    {
      id: "claude-code",
      title: "Claude Code",
      language: "shell",
      hint: t("quick.claude.hint"),
      body: `export ANTHROPIC_BASE_URL=${JSON.stringify(base)}
export ANTHROPIC_API_KEY=${JSON.stringify(key)}

claude`,
      footnote: t("quick.claude.note"),
    },
  ];
}

export default async function QuickstartPage() {
  const { userId } = await requireUser();
  const { t } = await getI18n();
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
  const providers = buildProviders(t, base, display, model);

  return (
    <div className="space-y-5">
      <Card className="border-mint/20 bg-mint/[0.04]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-2.5">
            <KeyRound size={16} className="mt-0.5 shrink-0 text-mint" />
            <div>
              <p className="text-[13px] font-medium">{t("quick.endpoint.title")}</p>
              <code className="mt-1 block break-all font-mono text-[12px] text-mint">
                {base}/v1
              </code>
              <p className="mt-1.5 text-[12px] text-muted">
                {t("quick.endpoint.hint")}
              </p>
            </div>
          </div>
          <Link
            href="/dashboard/keys"
            className="inline-flex shrink-0 items-center gap-1 text-[12px] text-muted hover:text-fg"
          >
            {t("quick.manageKeys")}
            <ArrowUpRight size={13} />
          </Link>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel/70 px-3 py-2">
          <span className="text-[11.5px] text-dim">{t("quick.activeKey")}</span>
          {activeKey ? (
            <>
              <code className="font-mono text-[12px] text-fg">
                {activeKey.key_display}
              </code>
              <Badge tone="ok">{activeKey.name}</Badge>
            </>
          ) : (
            <Badge tone="warn">{t("quick.noKey")}</Badge>
          )}
        </div>
        <p className="mt-2 text-[11.5px] text-dim">{t("quick.maskedNote")}</p>
      </Card>

      {!activeKey && (
        <Card className="border-warn/30 bg-warn/[0.06]">
          <div className="flex items-start gap-2.5">
            <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warn" />
            <div>
              <p className="text-[13px] font-medium text-warn">
                {t("quick.noKeyTitle")}
              </p>
              <p className="mt-0.5 text-[12px] text-muted">
                {t("quick.noKeyBody")}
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
                  label={t("quick.copy")}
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
            <p className="text-[13px] font-medium">{t("quick.compat.title")}</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-muted">
              {t("quick.compat.before")}{" "}
              <code className="font-mono text-fg">{base}/v1</code>.{" "}
              {t("quick.compat.middle")}{" "}
              <code className="font-mono text-fg">{base}/v1/chat/completions</code>;{" "}
              {t("quick.compat.after")}{" "}
              <code className="font-mono text-fg">{base}/v1/messages</code>.
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
