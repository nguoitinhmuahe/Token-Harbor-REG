"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { TableWrap, Td, Th } from "@/components/ui/table";
import type { UpstreamKey } from "@/lib/types";

export type MaskedKey = Pick<UpstreamKey, "id" | "label" | "is_active" | "status" | "req_used" | "error_count"> & { tail: string };

export function parseKeys(raw: string): string[] {
  return [...new Set(raw.split(/[\s,]+/).filter(Boolean))];
}

async function send(url: string, method: string, body?: Record<string, unknown>) {
  const response = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!response.ok || payload?.ok !== true) {
    throw new Error(typeof payload?.error === "string" ? payload.error : `Request failed (${response.status}).`);
  }
  return payload;
}

export function ProviderKeys({ providerId, keys, total, baseUrl }: {
  providerId: string;
  keys: MaskedKey[];
  total: number;
  baseUrl: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [raw, setRaw] = useState("");
  const [label, setLabel] = useState("");
  const [overrideUrl, setOverrideUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string | null>(null);
  const parsedKeys = parseKeys(raw);

  async function importKeys(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!parsedKeys.length || parsedKeys.length > 500) {
      setError("Supply between 1 and 500 unique keys.");
      return;
    }
    if (parsedKeys.some((key) => key.length < 3 || key.length > 512)) {
      setError("Each key must be between 3 and 512 characters.");
      return;
    }
    setBusy("import");
    setError(null);
    try {
      const payload = await send(`/api/admin/providers/${providerId}/keys`, "POST", {
        keys: parsedKeys, label: label.trim(), base_url: overrideUrl.trim(),
      });
      const summary = `Inserted ${payload.inserted}, updated ${payload.updated}, failed ${payload.failed}.`;
      toast(summary, payload.failed > 0);
      if (payload.failed > 0) setError(`${summary} Input retained so you can retry; existing keys are updated, not duplicated.`);
      else setRaw("");
      router.refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Import failed.");
    } finally {
      setBusy(null);
    }
  }

  async function mutate(key: MaskedKey, method: "PATCH" | "DELETE", body?: Record<string, unknown>) {
    if (busy) return;
    if (method === "DELETE" && !window.confirm(`Permanently delete key ${key.label}?`)) return;
    setBusy(key.id);
    setError(null);
    try {
      await send(`/api/admin/upstream-keys/${key.id}`, method, body);
      toast(method === "DELETE" ? "Key deleted." : "Key updated.");
      router.refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Key update failed.");
    } finally {
      setBusy(null);
    }
  }

  async function testProvider() {
    if (busy) return;
    setBusy("test");
    setError(null);
    setTestResult(null);
    try {
      const result = await send(`/api/admin/providers/${providerId}/test`, "POST");
      setTestResult(`Models endpoint returned HTTP ${result.http_status} in ${result.latency_ms} ms.`);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Provider test failed.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Card>
        <CardHeader title="Bulk import keys" hint="Separate keys with spaces, commas or newlines. Up to 500 unique keys per import." />
        <form onSubmit={importKeys} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="import-label">Label prefix (optional)</Label><Input id="import-label" maxLength={100} value={label} onChange={(event) => setLabel(event.target.value)} disabled={busy !== null} /></div>
            <div><Label htmlFor="import-base">Key base URL override (optional)</Label><Input id="import-base" type="url" placeholder={baseUrl} value={overrideUrl} onChange={(event) => setOverrideUrl(event.target.value)} disabled={busy !== null} /></div>
          </div>
          <p className="text-[12px] text-muted">Existing keys are reassigned to this provider and relabeled without resetting health or availability. Provider routing uses the provider base URL.</p>
          <div><Label htmlFor="import-keys">API keys</Label><Textarea id="import-keys" value={raw} onChange={(event) => setRaw(event.target.value)} autoComplete="off" spellCheck={false} disabled={busy !== null} required /></div>
          <div className="flex items-center gap-3">
            <Button type="submit" variant="primary" loading={busy === "import"} disabled={busy !== null || !parsedKeys.length || parsedKeys.length > 500}>Import keys</Button>
            <span className="text-[12px] text-muted">{parsedKeys.length} unique keys</span>
          </div>
        </form>
      </Card>
      {error ? <p role="alert" className="text-[13px] text-bad">{error}</p> : null}
      <Card>
        <CardHeader title={`Provider keys (${total})`} hint="Only masked key suffixes are shown. The models test uses one active key and does not change key health." action={<Button size="sm" loading={busy === "test"} disabled={busy !== null} onClick={testProvider}>Test provider</Button>} />
        {testResult ? <p role="status" className="mb-3 text-[12px] text-ok">{testResult}</p> : null}
        <TableWrap>
          <thead><tr><Th>Label / key</Th><Th>Status</Th><Th>Requests / errors</Th><Th>Actions</Th></tr></thead>
          <tbody>
            {keys.length === 0 ? <tr><Td colSpan={4}>No keys on this page.</Td></tr> : keys.map((key) => (
              <tr key={key.id}>
                <Td><div>{key.label}</div><code className="text-dim">••••••••{key.tail}</code></Td>
                <Td><Select aria-label={`Status for ${key.label}`} value={key.status} disabled={busy !== null} onChange={(event) => void mutate(key, "PATCH", { status: event.target.value })}>
                  <option value="healthy">healthy</option><option value="cooldown">cooldown</option><option value="exhausted">exhausted</option><option value="invalid">invalid</option>
                </Select></Td>
                <Td>{key.req_used} / {key.error_count}</Td>
                <Td><div className="flex gap-2">
                  <Button size="sm" disabled={busy !== null} onClick={() => void mutate(key, "PATCH", { is_active: !key.is_active })} aria-label={`${key.is_active ? "Disable" : "Enable"} ${key.label}`}>{key.is_active ? "Disable" : "Enable"}</Button>
                  <Button size="sm" variant="danger" disabled={busy !== null} onClick={() => void mutate(key, "DELETE")} aria-label={`Delete ${key.label}`}>Delete</Button>
                </div></Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      </Card>
    </>
  );
}
