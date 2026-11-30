"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, Coins, ShieldCheck } from "lucide-react";
import { Button, Input, Label, Modal } from "@/components/ui";
import { useToast } from "@/components/toast";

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

export function UserActions({
  userId,
  email,
  balance,
  isBanned,
}: {
  userId: string;
  email: string;
  balance: number;
  isBanned: boolean;
}) {
  const router = useRouter();
  const toast = useToast();

  const [creditsOpen, setCreditsOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [banPending, setBanPending] = useState(false);

  const openCredits = () => {
    setAmount("");
    setFormError(null);
    setCreditsOpen(true);
  };

  const closeCredits = () => {
    if (saving) return;
    setCreditsOpen(false);
    setFormError(null);
  };

  const parsedAmount = Number(amount);
  const validAmount =
    amount.trim() !== "" && Number.isSafeInteger(parsedAmount) && parsedAmount !== 0;
  const preview = validAmount ? Math.max(0, balance + parsedAmount) : null;

  const adjust = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    if (!validAmount) {
      setFormError("Enter a non-zero whole number. Use a minus sign to deduct.");
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "credits", amount: parsedAmount }),
      });
      if (!res.ok) throw new Error(await readError(res));
      toast(
        `${parsedAmount > 0 ? "Added" : "Removed"} ${Math.abs(parsedAmount).toLocaleString("en-US")} credits ${parsedAmount > 0 ? "to" : "from"} ${email}.`,
      );
      setCreditsOpen(false);
      router.refresh();
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Could not adjust the balance.",
      );
    } finally {
      setSaving(false);
    }
  };

  const toggleBan = async () => {
    if (banPending) return;
    setBanPending(true);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: isBanned ? "unban" : "ban" }),
      });
      if (!res.ok) throw new Error(await readError(res));
      toast(`${isBanned ? "Unbanned" : "Banned"} ${email}.`);
      router.refresh();
    } catch (error) {
      toast(
        error instanceof Error ? error.message : "Could not update the user.",
        true,
      );
    } finally {
      setBanPending(false);
    }
  };

  return (
    <div className="inline-flex gap-1.5">
      <Button
        size="sm"
        variant="secondary"
        onClick={openCredits}
        aria-label={`Adjust credits for ${email}`}
      >
        <Coins size={13} />
        Credits
      </Button>
      <Button
        size="sm"
        variant={isBanned ? "primary" : "danger"}
        loading={banPending}
        onClick={() => void toggleBan()}
      >
        {!banPending &&
          (isBanned ? <ShieldCheck size={13} /> : <Ban size={13} />)}
        {isBanned ? "Unban" : "Ban"}
      </Button>

      <Modal
        open={creditsOpen}
        title="Adjust credits"
        onClose={closeCredits}
        width="sm"
      >
        <form onSubmit={(event) => void adjust(event)} className="space-y-3">
          <div className="rounded-lg border border-line bg-panel-2/50 px-3 py-2">
            <div className="text-[11px] uppercase tracking-wide text-dim">
              Current balance
            </div>
            <div className="num mt-0.5 text-[13px] font-medium">
              {balance.toLocaleString("en-US")} credits
            </div>
            <div className="truncate text-[11.5px] text-muted">{email}</div>
          </div>

          <div>
            <Label htmlFor="credit-amount">Delta (credits)</Label>
            <Input
              id="credit-amount"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder="e.g. 50000 or -25000"
              inputMode="numeric"
              autoFocus
            />
            <p className="mt-1 text-[11px] text-dim">
              Positive adds, negative deducts. 1,000,000 credits = $1.
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {[10_000, 100_000, 1_000_000, -10_000, -100_000].map((value) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setAmount(String(value))}
              >
                {value > 0 ? "+" : ""}
                {value.toLocaleString("en-US")}
              </Button>
            ))}
          </div>

          {preview !== null && (
            <p className="num text-[12px] text-muted">
              New balance:{" "}
              <span className="font-medium text-fg">
                {preview.toLocaleString("en-US")} credits
              </span>
              {balance + (parsedAmount || 0) < 0 && (
                <span className="text-warn"> (clamped at zero)</span>
              )}
            </p>
          )}

          {formError && (
            <div className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad">
              {formError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={closeCredits}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" loading={saving}>
              Apply
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
