"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Download, Ticket, Wand2 } from "lucide-react";
import {
  Button,
  CopyButton,
  Input,
  Label,
  Select,
  TableWrap,
  Td,
  Th,
} from "@/components/ui";
import { formatVnd } from "@/lib/vnd";
import { useToast } from "@/components/toast";

interface GeneratedCode {
  id: string;
  code: string;
  kind: "wallet" | "credits";
  credits: number;
  max_uses: number;
}

function isGeneratedCode(value: unknown): value is GeneratedCode {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.id === "string" &&
    typeof row.code === "string" &&
    (row.kind === "wallet" || row.kind === "credits") &&
    typeof row.credits === "number" &&
    typeof row.max_uses === "number"
  );
}

function parseGenerated(raw: unknown): GeneratedCode[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isGeneratedCode);
}

async function readError(res: Response): Promise<string> {
  try {
    const raw: unknown = await res.json();
    if (raw && typeof raw === "object" && "error" in raw) {
      const value = (raw as { error?: unknown }).error;
      if (typeof value === "string" && value.length > 0) return value;
    }
  } catch {
    // fall through to the generic message
  }
  return `Request failed (${res.status}).`;
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const area = document.createElement("textarea");
    area.value = value;
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

export function CodeGenerator() {
  const router = useRouter();
  const toast = useToast();

  const [kind, setKind] = useState<"wallet" | "credits">("credits");
  const [count, setCount] = useState("10");
  const [credits, setCredits] = useState("100000");
  const [maxUses, setMaxUses] = useState("1");
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generated, setGenerated] = useState<GeneratedCode[]>([]);

  const generate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (generating) return;
    setError(null);

    const parsedCount = Number(count);
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 50) {
      setError("Count must be a whole number between 1 and 50.");
      return;
    }
    const parsedCredits = Number(credits);
    if (!Number.isSafeInteger(parsedCredits) || parsedCredits < 1) {
      setError("Value must be a positive safe whole number.");
      return;
    }
    const parsedUses = maxUses.trim() === "" ? 1 : Number(maxUses);
    if (!Number.isInteger(parsedUses) || parsedUses < 1 || parsedUses > 1_000_000) {
      setError("Max uses must be a whole number between 1 and 1,000,000.");
      return;
    }

    setGenerating(true);
    try {
      const res = await fetch("/api/admin/codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          count: parsedCount,
          credits: parsedCredits,
          max_uses: parsedUses,
        }),
      });
      if (!res.ok) throw new Error(await readError(res));

      const raw: unknown = await res.json();
      const rows =
        raw && typeof raw === "object" && "codes" in raw
          ? parseGenerated((raw as { codes?: unknown }).codes)
          : [];
      if (rows.length === 0) throw new Error("The server returned no codes.");

      setGenerated(rows);
      toast(`Generated ${rows.length} code${rows.length === 1 ? "" : "s"}.`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate codes.");
    } finally {
      setGenerating(false);
    }
  };

  const copyAll = async () => {
    if (generated.length === 0) return;
    await copyText(generated.map((row) => row.code).join("\n"));
    toast(`Copied ${generated.length} code${generated.length === 1 ? "" : "s"}.`);
  };

  const downloadCsv = () => {
    if (generated.length === 0) return;
    const lines = [
      "code,kind,value,max_uses",
      ...generated.map((row) =>
        [csvCell(row.code), csvCell(row.kind), csvCell(row.credits), csvCell(row.max_uses)].join(","),
      ),
    ];
    const blob = new Blob([`${lines.join("\n")}\n`], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `redemption-codes-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 text-mint">
          <Ticket size={16} />
        </span>
        <div>
          <h2 className="text-[13px] font-semibold tracking-tight">
            Generate codes
          </h2>
          <p className="mt-0.5 text-[12px] text-muted">
            Each code adds VND to the wallet or usage credits, once per allowed use.
          </p>
        </div>
      </div>

      <form
        onSubmit={(event) => void generate(event)}
        className="grid gap-3 sm:grid-cols-3"
      >
        <div className="sm:col-span-3">
          <Label htmlFor="code-kind">Kind</Label>
          <Select id="code-kind" value={kind} onChange={(event) => setKind(event.target.value as "wallet" | "credits")} disabled={generating}>
            <option value="credits">Usage credits</option>
            <option value="wallet">Wallet (VND)</option>
          </Select>
        </div>
        <div>
          <Label htmlFor="code-count">Count (1–50)</Label>
          <Input
            id="code-count"
            value={count}
            onChange={(event) => setCount(event.target.value)}
            inputMode="numeric"
          />
        </div>
        <div>
          <Label htmlFor="code-credits">{kind === "wallet" ? "VND per use" : "Credits per use"}</Label>
          <Input
            id="code-credits"
            value={credits}
            onChange={(event) => setCredits(event.target.value)}
            inputMode="numeric"
          />
          <p className="mt-1 text-[11px] text-dim">{kind === "wallet" ? "Wallet funds buy shop packs." : "1,000,000 credits = $1."}</p>
        </div>
        <div>
          <Label htmlFor="code-uses">Max uses</Label>
          <Input
            id="code-uses"
            value={maxUses}
            onChange={(event) => setMaxUses(event.target.value)}
            inputMode="numeric"
          />
          <p className="mt-1 text-[11px] text-dim">1 = single-use code.</p>
        </div>

        {error && (
          <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad sm:col-span-3">
            {error}
          </div>
        )}

        <div className="sm:col-span-3">
          <Button type="submit" variant="primary" size="sm" loading={generating}>
            {!generating && <Wand2 size={14} />}
            Generate
          </Button>
        </div>
      </form>

      {generated.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] text-muted">
              {generated.length} new code{generated.length === 1 ? "" : "s"} — hand
              these out now.
            </span>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => void copyAll()}>
                Copy all
              </Button>
              <Button type="button" size="sm" variant="secondary" onClick={downloadCsv}>
                <Download size={13} />
                CSV
              </Button>
            </div>
          </div>

          <TableWrap>
            <thead>
              <tr>
                <Th>Code</Th>
                <Th>Kind</Th>
                <Th className="text-right">Value</Th>
                <Th className="text-right">Max uses</Th>
                <Th className="text-right">Copy</Th>
              </tr>
            </thead>
            <tbody>
              {generated.map((row) => (
                <tr key={row.id}>
                  <Td>
                    <code className="font-mono text-[12px] text-mint">{row.code}</code>
                  </Td>
                  <Td>{row.kind}</Td>
                  <Td className="num text-right">
                    {row.kind === "wallet" ? formatVnd(row.credits) : row.credits.toLocaleString("en-US")}
                  </Td>
                  <Td className="num text-right text-muted">{row.max_uses}</Td>
                  <Td className="text-right">
                    <CopyButton value={row.code} label="" />
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </div>
      )}
    </div>
  );
}
