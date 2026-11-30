"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Input, Label } from "@/components/ui";
import { useToast } from "@/components/toast";
import { formatVnd } from "@/lib/vnd";

export function WalletForm({ userId, email, walletVnd }: {
  userId: string;
  email: string;
  walletVnd: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const delta = Number(amount);
    if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 1_000_000_000_000) {
      setError("Enter a non-zero whole VND amount within ±1,000,000,000,000.");
      return;
    }
    if (!window.confirm(`Adjust ${email} by ${formatVnd(delta)}? Deductions stop at zero.`)) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/wallet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ user_id: userId, amount: delta }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true) {
        setError(payload?.error ?? `Could not adjust wallet (${response.status}).`);
        return;
      }
      toast(`Wallet updated: ${formatVnd(payload.wallet_vnd)}.`);
      setAmount("");
      router.refresh();
    } catch {
      setError("Connection failed. Check the current balance before retrying; the adjustment may have completed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3">
      <div>
        <Label htmlFor="wallet-adjustment">Adjustment (VND)</Label>
        <Input id="wallet-adjustment" value={amount} onChange={(event) => setAmount(event.target.value)} type="number" step="1" min="-1000000000000" max="1000000000000" required disabled={busy} />
        <p className="mt-1 text-[11px] text-dim">Positive adds funds; negative deducts. Balance cannot fall below zero. Current: {formatVnd(walletVnd)}.</p>
      </div>
      {error && <p role="alert" className="text-[12px] text-bad">{error}</p>}
      <Button type="submit" variant="primary" loading={busy}>Apply adjustment</Button>
    </form>
  );
}
