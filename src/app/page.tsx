import Link from "next/link";
import {
  ArrowRight,
  Gauge,
  ShieldCheck,
  Terminal,
  Wallet,
} from "lucide-react";
import { env } from "@/lib/env";
import { publicModels, type PublicModel } from "@/lib/models";
import { PACKAGES } from "@/lib/packages";
import { SiteNav } from "@/components/site-nav";
import { FrostScene } from "@/components/frost-scene";
import {
  Badge,
  Card,
  CopyButton,
  Empty,
  TableWrap,
  Td,
  Th,
} from "@/components/ui";

export const revalidate = 60;

const OPENAI_SNIPPET = (site: string): string => `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${site}/v1",
  apiKey: process.env.VXEZEROUTER_KEY,
});

const res = await client.chat.completions.create({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "Hello" }],
});

console.log(res.choices[0]?.message?.content);`;

const ANTHROPIC_SNIPPET = (site: string): string => `import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic({
  baseURL: "${site}",
  apiKey: process.env.ANTHROPIC_AUTH_TOKEN,
});

const msg = await client.messages.create({
  model: "claude-sonnet-4",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Hello" }],
});

console.log(msg.content);`;

const CLAUDE_CODE_SNIPPET = (site: string): string => `export ANTHROPIC_BASE_URL=${site}
export ANTHROPIC_AUTH_TOKEN=sk-hub-your-key
export ANTHROPIC_MODEL=claude-sonnet-4

claude`;

function curlSnippet(site: string): string {
  return `curl ${site}/v1/chat/completions \\
  -H "Authorization: Bearer $VXEZEROUTER_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gpt-4o-mini",
    "messages": [{ "role": "user", "content": "Hello" }]
  }'`;
}

function hostOf(site: string): string {
  try {
    return new URL(site).host;
  } catch {
    return site;
  }
}

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

function formatPrice(creditsPerMtok: number): string {
  const usd = creditsPerMtok / 1_000_000;
  return usd >= 0.01 ? `$${usd.toFixed(2)}` : `$${usd.toFixed(4)}`;
}

function Snippet({
  title,
  language,
  code,
}: {
  title: string;
  language: string;
  code: string;
}) {
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-0">
      <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-2 text-[12px] text-muted">
          <Terminal size={14} className="text-dim" />
          {title}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] uppercase tracking-wide text-dim">
            {language}
          </span>
          <CopyButton value={code} label="Copy" />
        </div>
      </div>
      <pre className="overflow-x-auto px-4 pb-4 font-mono text-[12px] leading-relaxed text-fg">
        <code>{code}</code>
      </pre>
    </Card>
  );
}

export default async function HomePage() {
  const models = await publicModels();
  const site = env.publicSiteUrl;

  return (
    <div className="home-page min-h-dvh bg-ink">
      <SiteNav />

      {/* Hero */}
      <section className="frost-hero relative overflow-hidden border-b border-line/60">
        <div className="grid-bg absolute inset-0" aria-hidden="true" />
        <div className="hero-layout relative mx-auto max-w-6xl px-4 pb-12 pt-12 md:pb-20 md:pt-20">
          <div className="hero-copy">
          <Badge tone="mint" className="mb-6">
            <span className="mr-2 size-1.5 rounded-full bg-mint" />
            Your models. One connection.
          </Badge>
          <h1 className="hero-title">
            All your models.<br />One clear route.
          </h1>
          <p className="mt-5 max-w-2xl text-[15px] text-muted md:text-base">
            VxezeRouter routes OpenAI- and Anthropic-compatible traffic across a
            pool of upstream keys with automatic failover, prepaid credits and
            per-key rate limits. Point your SDK at one base URL and keep your
            existing code.
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link
              href="/signup"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-mint/60 bg-mint px-5 text-[13px] font-medium text-mint-ink transition-colors hover:bg-mint/90"
            >
              Get API keys
              <ArrowRight size={15} />
            </Link>
            <Link
              href="/status"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-line bg-panel-2 px-5 text-[13px] text-fg transition-colors hover:border-line-2"
            >
              View status
            </Link>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-2">
            <span className="text-[11px] uppercase tracking-wide text-dim">
              Wire-compatible
            </span>
            <Badge tone="violet">OpenAI · /v1/chat/completions</Badge>
            <Badge tone="violet">Anthropic · /v1/messages</Badge>
            <Badge tone="neutral">Claude Code</Badge>
          </div>

          </div>
          <FrostScene />
          <div className="hero-request mt-6 min-w-0">
            <Card className="bg-panel/80 p-0 backdrop-blur">
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                <span className="text-[12px] text-muted">First request</span>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] uppercase tracking-wide text-dim">
                    shell
                  </span>
                  <CopyButton value={curlSnippet(site)} label="Copy" />
                </div>
              </div>
              <pre className="overflow-x-auto px-4 py-4 font-mono text-[12px] leading-relaxed text-fg">
                <code>{curlSnippet(site)}</code>
              </pre>
            </Card>
            <p className="mt-2 text-[11.5px] text-dim">
              Keys are created in your dashboard after signup. The gateway
              accepts{" "}
              <code className="font-mono text-muted">
                Authorization: Bearer sk-hub-…
              </code>{" "}
              or <code className="font-mono text-muted">x-api-key</code>.
            </p>
          </div>
        </div>
      </section>

      <main className="mx-auto max-w-6xl px-4">
        {/* SDK quickstart */}
        <section className="py-14">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">
                Drop-in SDK setup
              </h2>
              <p className="mt-1 text-[13px] text-muted">
                Keep the official clients. Change one base URL.
              </p>
            </div>
            <Badge tone="neutral" className="hidden md:inline-flex">
              API v1 · stable
            </Badge>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Snippet
              title="OpenAI SDK"
              language="typescript"
              code={OPENAI_SNIPPET(site)}
            />
            <Snippet
              title="Anthropic SDK"
              language="typescript"
              code={ANTHROPIC_SNIPPET(site)}
            />
            <Snippet
              title="Claude Code"
              language="env"
              code={CLAUDE_CODE_SNIPPET(site)}
            />
          </div>
        </section>

        {/* Models */}
        <section className="border-t border-line/60 py-14">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">
                Live model catalog
              </h2>
              <p className="mt-1 text-[13px] text-muted">
                Prices per 1M tokens. Charged from prepaid credits — 1,000,000
                credits = $1.
              </p>
            </div>
            <Link
              href="/signup"
              className="inline-flex items-center gap-1 text-[12.5px] text-mint hover:underline"
            >
              Get a key for every model
              <ArrowRight size={13} />
            </Link>
          </div>

          {models.length === 0 ? (
            <Empty
              title="No models published yet"
              hint="The operator has not activated any models. Check back shortly."
              action={
                <Link
                  href="/signup"
                  className="text-[12.5px] text-mint hover:underline"
                >
                  Create an account
                </Link>
              }
            />
          ) : (
            <TableWrap>
              <thead>
                <tr>
                  <Th>Model</Th>
                  <Th className="text-right">Context</Th>
                  <Th className="text-right">In / 1M</Th>
                  <Th className="text-right">Out / 1M</Th>
                  <Th className="text-right">Access</Th>
                </tr>
              </thead>
              <tbody>
                {models.map((model: PublicModel) => (
                  <tr key={model.id} className="hover:bg-panel-2/50">
                    <Td>
                      <span className="font-medium text-fg">{model.name}</span>
                      <span className="ml-2 font-mono text-[11.5px] text-dim">
                        {model.id}
                      </span>
                    </Td>
                    <Td className="num text-right text-muted">
                      {formatContext(model.context_window)}
                    </Td>
                    <Td className="num text-right text-mint">
                      {formatPrice(model.price_in_per_mtok)}
                    </Td>
                    <Td className="num text-right text-violet">
                      {formatPrice(model.price_out_per_mtok)}
                    </Td>
                    <Td className="text-right">
                      <Link
                        href="/signup"
                        className="text-[12px] text-mint hover:underline"
                      >
                        Use model
                      </Link>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </section>

        {/* Trust cards */}
        <section className="grid gap-4 border-t border-line/60 py-14 md:grid-cols-3">
          <Card>
            <span className="grid size-8 place-items-center rounded-md bg-mint/10 text-mint">
              <ShieldCheck size={16} />
            </span>
            <h3 className="mt-3 text-[13.5px] font-semibold">
              Automatic failover
            </h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
              Each model is backed by a pool of upstream keys. A failing key is
              marked, cooled down and skipped — the next request retries against
              a healthy one without a code change on your side.
            </p>
          </Card>
          <Card>
            <span className="grid size-8 place-items-center rounded-md bg-mint/10 text-mint">
              <Wallet size={16} />
            </span>
            <h3 className="mt-3 text-[13.5px] font-semibold">
              Prepaid credits
            </h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
              Top up once and spend down. There are no subscriptions and no
              surprise invoices; the gateway refuses requests the moment a
              balance cannot cover the call.
            </p>
          </Card>
          <Card>
            <span className="grid size-8 place-items-center rounded-md bg-mint/10 text-mint">
              <Gauge size={16} />
            </span>
            <h3 className="mt-3 text-[13.5px] font-semibold">
              Per-key rate limits
            </h3>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">
              Limits are enforced per key, not per account, so a runaway script
              on one key cannot starve the rest. Rotate or revoke keys at any
              time from the dashboard.
            </p>
          </Card>
        </section>

        {/* Pricing teaser */}
        <section className="border-t border-line/60 py-14">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">
                Buy credits
              </h2>
              <p className="mt-1 text-[13px] text-muted">
                Credit packs never expire. Larger packs include a bonus.
              </p>
            </div>
            <Link
              href="/shop"
              className="inline-flex items-center gap-1 text-[12.5px] text-mint hover:underline"
            >
              Full shop
              <ArrowRight size={13} />
            </Link>
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {PACKAGES.map((pack) => (
              <Card key={pack.id} className="flex flex-col">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13.5px] font-semibold">{pack.name}</h3>
                  {pack.id === "pro" && <Badge tone="mint">Popular</Badge>}
                </div>
                <p className="num mt-2 text-3xl font-semibold">{pack.price}</p>
                <p className="mt-1 text-[12px] text-muted">{pack.blurb}</p>
                <ul className="mt-4 flex-1 space-y-1.5 text-[12px] text-muted">
                  {pack.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-1.5">
                      <span className="mt-1.5 size-1 shrink-0 rounded-full bg-mint" />
                      {feature}
                    </li>
                  ))}
                </ul>
                <Link
                  href={`/shop`}
                  className="mt-5 inline-flex h-9 items-center justify-center rounded-lg border border-line bg-panel-2 text-[12.5px] text-fg transition-colors hover:border-line-2"
                >
                  Buy {pack.name}
                </Link>
              </Card>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-line bg-panel/40">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 md:flex-row md:items-center md:justify-between">
          <div className="text-[12px] text-dim">
            VxezeRouter — OpenAI- and Anthropic-compatible LLM gateway.
            <span className="mx-1.5">·</span>
            <span className="font-mono">{hostOf(site)}</span>
          </div>
          <nav className="flex flex-wrap items-center gap-4 text-[12px] text-muted">
            <Link href="/status" className="hover:text-fg">
              Status
            </Link>
            <Link href="/shop" className="hover:text-fg">
              Credits
            </Link>
            <Link href="/signup" className="hover:text-fg">
              Sign up
            </Link>
            <Link href="/login" className="hover:text-fg">
              Sign in
            </Link>
            <Link href="/dashboard" className="hover:text-fg">
              Dashboard
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
