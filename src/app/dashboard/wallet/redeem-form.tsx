"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { Gift } from "lucide-react";
import { Button, Input, Label } from "@/components/ui";
import { formatVnd } from "@/lib/vnd";
import { useToast } from "@/components/toast";
import { useI18n } from "@/components/i18n-provider";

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
  const { t, locale } = useI18n();
  const numLocale = locale === "vi" ? "vi-VN" : locale;

  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (busy) return;

      const trimmed = code.trim();
      if (!trimmed) {
        setError(t("billing.codeRequired"));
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
          setError(payload?.error ?? t("billing.redeem.err", { status: response.status }));
          return;
        }

        const balance =
          typeof payload.balance === "number" ? payload.balance : null;
        toast(
          balance === null
            ? t("wallet.redeem.ok")
            : payload?.kind === "wallet"
              ? t("wallet.redeem.okWallet", { amount: formatVnd(balance) })
              : t("wallet.redeem.okCredits", {
                  amount: balance.toLocaleString(numLocale),
                }),
        );
        setCode("");
        router.refresh();
      } catch {
        setError(t("billing.network"));
      } finally {
        setBusy(false);
      }
    },
    [busy, code, router, toast, t, numLocale],
  );

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3">
      <div>
        <Label htmlFor="wallet-code">{t("wallet.redeem.codeLabel")}</Label>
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
          {t("wallet.redeem.codeHint")}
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
        {t("wallet.redeem.submit")}
      </Button>
    </form>
  );
}

export default RedeemForm;
