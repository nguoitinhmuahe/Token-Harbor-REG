"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { Gift } from "lucide-react";
import { Button, Input, Label } from "@/components/ui";
import { formatVnd } from "@/lib/vnd";
import { useToast } from "@/components/toast";

interface RedeemResponse {
  ok?: boolean;
  error?: string;
  balance?: number;
  kind?: "wallet" | "credits";
}

const MAX_CODE = 64;

export function RedeemForm() {
  const router = useRouter();
  const toast = useToast();

  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (busy) return;

      const trimmed = code.trim();
      if (!trimmed) {
        setError("Nhập mã nạp tiền của bạn.");
        return;
      }

      setBusy(true);
      setError("");

      try {
        const response = await fetch("/api/user/redeem", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: trimmed }),
        });
        const payload = (await response
          .json()
          .catch(() => null)) as RedeemResponse | null;

        if (!response.ok || payload?.ok !== true) {
          setError(
            payload?.error ?? `Không đổi được mã (${response.status}).`,
          );
          return;
        }

        const balance =
          typeof payload.balance === "number" ? payload.balance : null;
        toast(
          balance !== null
            ? `Nhập mã thành công — ${payload?.kind === "wallet" ? `ví: ${formatVnd(balance)}` : `credits: ${balance.toLocaleString("vi-VN")}`}`
            : "Nhập mã thành công.",
        );
        setCode("");
        router.refresh();
      } catch {
        setError("Lỗi mạng — kiểm tra kết nối rồi thử lại.");
      } finally {
        setBusy(false);
      }
    },
    [busy, code, router, toast],
  );

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3">
      <div>
        <Label htmlFor="wallet-code">Mã nạp tiền</Label>
        <Input
          id="wallet-code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="TOPUP-XXXX-XXXX"
          className="font-mono uppercase"
          maxLength={MAX_CODE}
          autoComplete="off"
          autoCapitalize="characters"
        />
        <p className="mt-1 text-[11px] text-dim">
          Mã không phân biệt hoa thường. Mã ví cộng VND; mã credits cộng credit sử dụng API.
        </p>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-[12px] text-bad"
        >
          {error}
        </p>
      )}

      <Button type="submit" variant="primary" loading={busy}>
        <Gift size={14} />
        Nhập mã
      </Button>
    </form>
  );
}

export default RedeemForm;
