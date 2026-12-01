"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowUpRight,
  CornerDownLeft,
  Eraser,
  Send,
  Square,
  TriangleAlert,
} from "lucide-react";
import { fullApiKey, readCompletion } from "./request";
import type { PublicModel } from "@/lib/models";
import { useI18n } from "@/components/i18n-provider";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Input,
  Label,
  Select,
  Spinner,
  cn,
} from "@/components/ui";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface TokenUsage {
  prompt: number;
  completion: number;
  credits: number;
  estimated: boolean;
}

const KEY_STORAGE_PREFIX = "vxezrouter:key:";

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function estimateHistory(messages: ChatMessage[], pending: string): number {
  return messages.reduce(
    (sum, message) => sum + estimateTokens(message.content),
    0,
  ) + estimateTokens(pending);
}

export interface PlaygroundKey {
  id: string;
  name: string;
  key_display: string;
}

export function Playground({ models, keys, balance }: {
  models: PublicModel[];
  keys: PlaygroundKey[];
  balance: number;
}) {
  const { t } = useI18n();
  const [keyId, setKeyId] = useState(keys[0]?.id ?? "");
  const activeKey = keys.find((entry) => entry.id === keyId) ?? keys[0];
  return (
    <div className="space-y-3">
      <div>
        <Label htmlFor="playground-active-key">{t("play.key.active")}</Label>
        <Select id="playground-active-key" value={activeKey?.id ?? ""}
          onChange={(event) => setKeyId(event.target.value)}>
          {keys.map((entry) => <option key={entry.id} value={entry.id}>
            {entry.name} · {entry.key_display}
          </option>)}
        </Select>
      </div>
      {activeKey && <PlaygroundSession key={activeKey.id} models={models}
        activeKey={activeKey} balance={balance} />}
    </div>
  );
}

function PlaygroundSession({ models, activeKey, balance }: {
  models: PublicModel[];
  activeKey: PlaygroundKey;
  balance: number;
}) {
  const { id: keyId, name: keyName } = activeKey;
  const router = useRouter();
  const { t, locale } = useI18n();
  const numLocale = locale === "vi" ? "vi-VN" : locale;

  const [model, setModel] = useState(models[0]?.id ?? "");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [keyValue, setKeyValue] = useState("");
  const [keyOpen, setKeyOpen] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState("");
  const [usage, setUsage] = useState<TokenUsage | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const selectedModel = useMemo(
    () => models.find((entry) => entry.id === model) ?? models[0] ?? null,
    [model, models],
  );

  useEffect(() => {
    try {
      const stored = window.sessionStorage.getItem(`${KEY_STORAGE_PREFIX}${keyId}`);
      if (stored) setKeyValue(fullApiKey(stored));
    } catch {
      // storage can be unavailable in private windows
    }
  }, [keyId]);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, streaming]);

  const updateKey = (value: string) => {
    setKeyValue(value);
    try {
      window.sessionStorage.removeItem(`${KEY_STORAGE_PREFIX}${keyId}`);
      window.sessionStorage.setItem(`${KEY_STORAGE_PREFIX}${keyId}`, fullApiKey(value));
    } catch {
      // Invalid entries stay unsaved; blocked storage does not prevent sending.
    }
  };

  const patchAssistant = (content: string) => {
    setMessages((prev) => {
      const next = prev.slice();
      const last = next[next.length - 1];
      if (last && last.role === "assistant") {
        next[next.length - 1] = { ...last, content };
      }
      return next;
    });
  };

  const stop = () => {
    abortRef.current?.abort();
  };

  const clear = () => {
    if (streaming) return;
    setMessages([]);
    setUsage(null);
    setError("");
  };

  const send = async () => {
    const trimmed = input.trim();
    if (!trimmed || busyRef.current) return;
    let secret: string;
    try {
      secret = fullApiKey(keyValue);
    } catch (err) {
      setError((err as Error).message);
      setKeyOpen(true);
      return;
    }
    busyRef.current = true;

    const history: ChatMessage[] = [
      ...messages.filter((message) => message.content.length > 0),
      { role: "user", content: trimmed },
    ];
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setError("");
    setUsage(null);
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    let answer = "";
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;

    try {
      const response = await fetch("/v1/chat/completions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${secret}`,
          accept: "text/event-stream",
        },
        body: JSON.stringify({ model, messages: history, stream: true }),
        signal: controller.signal,
      });

      await readCompletion(response, (chunk) => {
        if (typeof chunk.usage?.prompt_tokens === "number") {
          promptTokens = chunk.usage.prompt_tokens;
        }
        if (typeof chunk.usage?.completion_tokens === "number") {
          completionTokens = chunk.usage.completion_tokens;
        }
        const delta = chunk.choices?.[0]?.delta?.content;
        if (typeof delta === "string") {
          answer += delta;
          patchAssistant(answer);
        }
      });
    } catch (err) {
      if ((err as { name?: string }).name !== "AbortError") {
        setError(
          err instanceof Error ? err.message : t("play.streamFailed"),
        );
      }
    } finally {
      abortRef.current = null;
      busyRef.current = false;
      setStreaming(false);

      const resolvedPrompt =
        promptTokens ?? estimateHistory(history, "");
      const resolvedCompletion =
        completionTokens ?? (answer ? estimateTokens(answer) : 0);
      const estimated = promptTokens === null || completionTokens === null;
      const credits = selectedModel
        ? Math.max(
            1,
            Math.ceil(
              (selectedModel.price_in_per_mtok * resolvedPrompt +
                selectedModel.price_out_per_mtok * resolvedCompletion) /
                1_000_000,
            ),
          )
        : resolvedPrompt + resolvedCompletion;

      if (answer || promptTokens !== null || completionTokens !== null) setUsage({
        prompt: resolvedPrompt,
        completion: resolvedCompletion,
        credits,
        estimated,
      });
      router.refresh();
    }
  };

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader
          title={t("play.session.title")}
          hint={t("play.session.hint")}
          action={
            <Badge tone={balance > 0 ? "ok" : "bad"}>
              {t("play.credits", {
                credits: balance.toLocaleString(numLocale),
              })}
            </Badge>
          }
        />

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="playground-model">{t("play.model")}</Label>
            <Select
              id="playground-model"
              value={model}
              disabled={streaming}
              onChange={(event) => setModel(event.target.value)}
            >
              {models.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </Select>
            {selectedModel && (
              <p className="mt-1 text-[11px] text-dim">
                {t("play.context", {
                  tokens: selectedModel.context_window.toLocaleString(numLocale),
                  in: selectedModel.price_in_per_mtok,
                  out: selectedModel.price_out_per_mtok,
                })}
              </p>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between">
              <Label htmlFor="playground-key" className="mb-1.5">
                {t("play.key.label", { name: keyName })}
              </Label>
              <button
                type="button"
                onClick={() => setKeyOpen((value) => !value)}
                className="mb-1.5 text-[11px] text-muted hover:text-fg"
              >
                {keyOpen ? t("play.key.hide") : t("play.key.replace")}
              </button>
            </div>
            {keyOpen ? (
              <Input
                id="playground-key"
                type="password"
                value={keyValue}
                onChange={(event) => updateKey(event.target.value)}
                className="font-mono text-[11.5px]"
                placeholder={t("play.key.placeholder")}
                spellCheck={false}
                autoComplete="off"
                disabled={streaming}
              />
            ) : (
              <div className="flex h-10 items-center rounded-lg border border-line bg-ink px-3">
                <code className="truncate font-mono text-[11.5px] text-muted">
                  {keyValue ? t("play.key.entered") : t("play.key.none")}
                </code>
              </div>
            )}
            <p className="mt-1 text-[11px] text-dim">
              {t("play.key.help.before")}{" "}
              <Link
                href="/dashboard/keys"
                className="inline-flex items-center gap-0.5 text-muted hover:text-fg"
              >
                {t("play.key.manage")}
                <ArrowUpRight size={11} />
              </Link>
            </p>
          </div>
        </div>
      </Card>

      <Card className="flex flex-col p-0!">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-[13px] font-semibold tracking-tight">
            {t("play.conversation")}
          </h2>
          <div className="flex items-center gap-2">
            {usage && (
              <span className="num text-[11px] text-dim">
                {t("play.usage", {
                  prompt: usage.prompt.toLocaleString(numLocale),
                  completion: usage.completion.toLocaleString(numLocale),
                  total: (usage.prompt + usage.completion).toLocaleString(numLocale),
                })}
                {usage.estimated ? t("play.usageEst") : ""} ·{" "}
                {t("play.credits", {
                  credits: usage.credits.toLocaleString(numLocale),
                })}
              </span>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={clear}
              disabled={streaming || messages.length === 0}
            >
              <Eraser size={13} />
              {t("play.clear")}
            </Button>
          </div>
        </div>

        <div
          ref={scrollRef}
          className="max-h-[52vh] min-h-[260px] space-y-3 overflow-y-auto px-4 py-4"
        >
          {messages.length === 0 && (
            <div className="flex h-full min-h-[220px] flex-col items-center justify-center text-center">
              <CornerDownLeft size={18} className="text-dim" />
              <p className="mt-2 text-[12.5px] font-medium">
                {t("play.start.title")}
              </p>
              <p className="mt-1 max-w-xs text-[11.5px] text-muted">
                {t("play.start.hint")}
              </p>
            </div>
          )}

          {messages.map((message, index) => {
            const isUser = message.role === "user";
            const isLast = index === messages.length - 1;
            const pending = streaming && isLast && !isUser;
            return (
              <div
                key={`${message.role}-${index}`}
                className={cn(
                  "flex flex-col gap-1",
                  isUser ? "items-end" : "items-start",
                )}
              >
                <span className="text-[10.5px] uppercase tracking-wide text-dim">
                  {isUser ? t("play.role.you") : t("play.role.assistant")}
                </span>
                <div
                  className={cn(
                    "max-w-[88%] whitespace-pre-wrap break-words rounded-lg border px-3 py-2 text-[12.5px] leading-relaxed",
                    isUser
                      ? "border-mint/25 bg-mint/10 text-fg"
                      : "border-line bg-panel-2 text-fg",
                  )}
                >
                  {message.content}
                  {pending && (
                    <Spinner className="ml-1.5 size-3 align-middle" />
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {error && (
          <div role="alert" className="mx-4 mb-3 flex items-start gap-2 rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad">
            <TriangleAlert size={14} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="border-t border-line p-3">
          <textarea
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              }
            }}
            placeholder={t("play.input.placeholder")}
            rows={3}
            disabled={streaming}
            className="w-full resize-none rounded-lg border border-line bg-ink px-3 py-2 text-[12.5px] text-fg placeholder:text-dim focus:border-mint/60 focus:outline-none focus:ring-2 focus:ring-mint/20 disabled:opacity-60"
          />
          <div className="mt-2 flex items-center justify-between">
            <span className="text-[11px] text-dim">
              {t("play.rpmNote")}
            </span>
            {streaming ? (
              <Button variant="secondary" size="sm" onClick={stop}>
                <Square size={12} />
                {t("play.stop")}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                onClick={() => void send()}
                disabled={input.trim().length === 0}
              >
                <Send size={13} />
                {t("play.send")}
              </Button>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
